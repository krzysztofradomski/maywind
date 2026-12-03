// Ingest Worker. Games POST batches to /v1/e as text/plain JSON (text/plain avoids a CORS preflight
// and works with navigator.sendBeacon):
//   { "key": "pk_...", "install": "<random id>", "session": "<random id>", "platform": "web",
//     "version": "1.2.0", "events": [{ "type": "progress", "name": "level-1", "status": "complete", "ts": 1764800000000 }] }
// IP addresses and user agents are never read.

import { MAX_BODY_BYTES, validate } from "./validate.ts";

// Reads at most `limit` bytes so an oversized or endless body can't exhaust memory.
async function readCapped(req: Request, limit: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > limit) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(all);
}

const CORS = {
  "access-control-allow-origin": "*", // games run on any origin: itch.io, capacitor://localhost, file://
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

const reply = (status: number, error?: string) =>
  new Response(error ? JSON.stringify({ error }) : null, {
    status,
    headers: error ? { ...CORS, "content-type": "application/json" } : CORS,
  });

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname !== "/v1/e") return reply(404, "not found");
    if (req.method === "OPTIONS") return reply(204);
    if (req.method !== "POST") return reply(405, "method not allowed");

    const text = await readCapped(req, MAX_BODY_BYTES);
    if (text === null) return reply(413, "payload too large");
    let body: unknown;
    try { body = JSON.parse(text); } catch { return reply(400, "invalid json"); }
    const batch = validate(body);
    if (typeof batch === "string") return reply(400, batch);

    const { success } = await env.LIMITER.limit({ key: batch.key });
    if (!success) return reply(429, "rate limited");

    const projectId = await env.KEYS.get(batch.key, { cacheTtl: 300 });
    if (!projectId) return reply(403, "unknown key");

    const insert = env.DB.prepare(
      "INSERT INTO events (project_id, install_id, session_id, platform, version, type, name, status, value, ts, day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    // ponytail: no event ids, so a retried batch whose response was lost is stored twice. Add an id + unique index if that skews numbers.
    await env.DB.batch(batch.rows.map((r) =>
      insert.bind(projectId, r.install_id, r.session_id, r.platform, r.version, r.type, r.name, r.status, r.value, r.ts, r.day),
    ));
    return reply(204);
  },
} satisfies ExportedHandler<IngestEnv>;
