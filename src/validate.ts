// Payload validation for the ingest Worker. Only fields listed here are stored.

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_EVENTS = 100;
const MAX_AGE_MS = 30 * 24 * 3600 * 1000; // offline queues can hold events this long
const MAX_SKEW_MS = 3600 * 1000;

const TYPES = new Set(["session_start", "session_end", "progress", "design", "error"]);
const PLATFORMS = new Set(["web", "ios", "android", "steam"]);
const STATUSES = new Set(["start", "complete", "fail"]);
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const VERSION = /^[A-Za-z0-9._+-]{1,32}$/;
const NAME = /^[A-Za-z0-9_.:/-]{1,64}$/;

export type Row = {
  install_id: string; session_id: string; platform: string; version: string;
  type: string; name: string | null; status: string | null; value: number | null; ts: number; day: string;
};

export type Batch = { key: string; rows: Row[] };

// Returns the batch or an error message. One bad event rejects the whole batch (the SDK drops 4xx batches).
export function validate(body: unknown, now = Date.now()): Batch | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "body must be an object";
  const b = body as Record<string, unknown>;
  if (typeof b.key !== "string" || b.key.length > 64) return "bad key";
  if (typeof b.install !== "string" || !ID.test(b.install)) return "bad install";
  if (typeof b.session !== "string" || !ID.test(b.session)) return "bad session";
  if (typeof b.platform !== "string" || !PLATFORMS.has(b.platform)) return "bad platform";
  if (typeof b.version !== "string" || !VERSION.test(b.version)) return "bad version";
  if (!Array.isArray(b.events) || b.events.length === 0 || b.events.length > MAX_EVENTS) return `events must be 1-${MAX_EVENTS} items`;

  const rows: Row[] = [];
  for (const e of b.events as unknown[]) {
    if (!e || typeof e !== "object") return "bad event";
    const { type, name, status, value, ts } = e as Record<string, unknown>;
    if (typeof type !== "string" || !TYPES.has(type)) return "bad event type";
    if (typeof ts !== "number" || !Number.isInteger(ts) || ts < now - MAX_AGE_MS || ts > now + MAX_SKEW_MS) return "bad ts";
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) return "bad value";

    let n: string | null = null;
    let s: string | null = null;
    if (type === "progress" || type === "design") {
      if (typeof name !== "string" || !NAME.test(name)) return "bad name";
      n = name;
    }
    if (type === "progress") {
      if (typeof status !== "string" || !STATUSES.has(status)) return "bad status";
      s = status;
    }
    if (type === "error") {
      if (typeof name !== "string" || name.length === 0) return "bad error message";
      n = name.slice(0, 300);
    }
    rows.push({
      install_id: b.install, session_id: b.session, platform: b.platform, version: b.version,
      type, name: n, status: s, value: typeof value === "number" ? value : null,
      ts, day: new Date(ts).toISOString().slice(0, 10),
    });
  }
  return { key: b.key, rows };
}
