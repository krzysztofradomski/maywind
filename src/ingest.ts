// The public endpoints games talk to.
//   POST /v1/e          batched events, as text/plain JSON (no CORS preflight, works with navigator.sendBeacon)
//   GET  /v1/c?k=<key>  the game's remote config and running experiments
// IP addresses and user agents are never read. Country is Cloudflare's two-letter edge lookup.
import { liveConfig } from "./config.ts";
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
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

const reply = (status: number, error?: string) =>
  new Response(error ? JSON.stringify({ error }) : null, {
    status,
    headers: error ? { ...CORS, "content-type": "application/json" } : CORS,
  });

async function project(env: Env, key: string): Promise<string | Response> {
  const { success } = await env.LIMITER.limit({ key });
  if (!success) return reply(429, "rate limited");
  return (await env.KEYS.get(key, { cacheTtl: 300 })) ?? reply(403, "unknown key");
}

async function events(req: Request, env: Env): Promise<Response> {
  const text = await readCapped(req, MAX_BODY_BYTES);
  if (text === null) return reply(413, "payload too large");
  let body: unknown;
  try { body = JSON.parse(text); } catch { return reply(400, "invalid json"); }
  const batch = validate(body);
  if (typeof batch === "string") return reply(400, batch);

  const projectId = await project(env, batch.key);
  if (projectId instanceof Response) return projectId;

  const cc: unknown = (req as Request<unknown, IncomingRequestCfProperties>).cf?.country;
  const country = typeof cc === "string" && /^[A-Z]{2}$/.test(cc) && cc !== "XX" && cc !== "T1" ? cc : null;
  const first = batch.rows[0];
  const firstDay = batch.rows.reduce((d, r) => (r.day < d ? r.day : d), first.day);

  const insert = env.DB.prepare(
    "INSERT INTO events (project_id, install_id, session_id, platform, version, type, name, status, value, item, currency, country, ts, day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  // ponytail: no event ids, so a retried batch whose response was lost is stored twice. Add an id + unique index if that skews numbers.
  await env.DB.batch([
    ...batch.rows.map((r) =>
      insert.bind(projectId, r.install_id, r.session_id, r.platform, r.version, r.type, r.name, r.status, r.value, r.item, r.currency, country, r.ts, r.day)),
    env.DB.prepare(
      `INSERT INTO install_log (project_id, install_id, first_day, platform, version, country) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET first_day = MIN(first_day, excluded.first_day), country = COALESCE(country, excluded.country)`,
    ).bind(projectId, first.install_id, firstDay, first.platform, first.version, country),
    ...batch.ab.map(([experiment, variant]) =>
      env.DB.prepare("INSERT INTO assignments (project_id, experiment, install_id, variant, day) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING")
        .bind(projectId, experiment, first.install_id, variant, firstDay)),
  ]);
  return reply(204);
}

async function config(url: URL, env: Env): Promise<Response> {
  const key = url.searchParams.get("k") ?? "";
  if (!key || key.length > 64) return reply(400, "pass your project key as ?k=");
  const projectId = await project(env, key);
  if (projectId instanceof Response) return projectId;
  const live = (await liveConfig(env.KEYS, projectId)) ?? '{"v":0,"values":{},"experiments":[]}';
  return new Response(live, { headers: { ...CORS, "content-type": "application/json", "cache-control": "public, max-age=60" } });
}

export async function handleIngest(req: Request, env: Env, url: URL): Promise<Response> {
  if (req.method === "OPTIONS") return reply(204);
  if (url.pathname === "/v1/e") return req.method === "POST" ? events(req, env) : reply(405, "method not allowed");
  if (url.pathname === "/v1/c") return req.method === "GET" ? config(url, env) : reply(405, "method not allowed");
  return reply(404, "not found");
}
