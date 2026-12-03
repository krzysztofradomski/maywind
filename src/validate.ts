// Payload validation for the event endpoint. Only fields listed here are stored.

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_EVENTS = 100;
const MAX_AGE_MS = 30 * 24 * 3600 * 1000; // offline queues can hold events this long
const MAX_SKEW_MS = 3600 * 1000;

export const PLATFORMS = ["web", "ios", "android", "steam"];
const STATUS: Record<string, string[] | undefined> = {
  progress: ["start", "complete", "fail"],
  resource: ["source", "sink"],
  ad: ["show", "click", "reward", "fail"],
  error: ["info", "warning", "error", "critical"],
};
const TYPES = new Set(["session_start", "session_end", "progress", "design", "error", "business", "resource", "ad"]);
const NAMED = new Set(["progress", "design", "business", "resource", "ad"]);
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const VERSION = /^[A-Za-z0-9._+-]{1,32}$/;
export const NAME = /^[A-Za-z0-9_.:/-]{1,64}$/;
const ISO_CURRENCY = /^[A-Z]{3}$/;

export type Row = {
  install_id: string; session_id: string; platform: string; version: string;
  type: string; name: string | null; status: string | null; value: number | null;
  item: string | null; currency: string | null; ts: number; day: string;
};

export type Batch = { key: string; rows: Row[]; ab: [experiment: string, variant: string][] };

// Error messages are free text from any game client. Keep them printable and short so they can't smuggle
// control characters or hidden lines into logs, pages or an AI agent's context.
export const cleanText = (s: string, max = 300) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, max);

// Returns the batch or an error message. One bad event rejects the whole batch (the SDK drops 4xx batches).
export function validate(body: unknown, now = Date.now()): Batch | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "body must be an object";
  const b = body as Record<string, unknown>;
  if (typeof b.key !== "string" || b.key.length > 64) return "bad key";
  if (typeof b.install !== "string" || !ID.test(b.install)) return "bad install";
  if (typeof b.session !== "string" || !ID.test(b.session)) return "bad session";
  if (typeof b.platform !== "string" || !PLATFORMS.includes(b.platform)) return "bad platform";
  if (typeof b.version !== "string" || !VERSION.test(b.version)) return "bad version";
  if (!Array.isArray(b.events) || b.events.length === 0 || b.events.length > MAX_EVENTS) return `events must be 1-${MAX_EVENTS} items`;

  const ab: Batch["ab"] = [];
  if (b.ab !== undefined) {
    if (!b.ab || typeof b.ab !== "object" || Array.isArray(b.ab)) return "bad ab";
    const entries = Object.entries(b.ab as Record<string, unknown>);
    if (entries.length > 10) return "ab: at most 10 experiments";
    for (const [exp, variant] of entries) {
      if (!NAME.test(exp) || typeof variant !== "string" || !NAME.test(variant)) return "bad ab";
      ab.push([exp, variant]);
    }
  }

  const rows: Row[] = [];
  for (const e of b.events as unknown[]) {
    if (!e || typeof e !== "object") return "bad event";
    const { type, name, status, value, item, currency, ts } = e as Record<string, unknown>;
    if (typeof type !== "string" || !TYPES.has(type)) return "bad event type";
    if (typeof ts !== "number" || !Number.isInteger(ts) || ts < now - MAX_AGE_MS || ts > now + MAX_SKEW_MS) return "bad ts";
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) return "bad value";
    if (item !== undefined && (typeof item !== "string" || !NAME.test(item))) return "bad item";

    let n: string | null = null;
    let s: string | null = null;
    let c: string | null = null;
    if (NAMED.has(type)) {
      if (typeof name !== "string" || !NAME.test(name)) return "bad name";
      n = name;
    }
    const allowed = STATUS[type];
    if (allowed) {
      if (type === "error" && status === undefined) s = "error";
      else if (typeof status !== "string" || !allowed.includes(status)) return "bad status";
      else s = status;
    }
    if (type === "error") {
      if (typeof name !== "string" || !cleanText(name)) return "bad error message";
      n = cleanText(name);
    }
    if (type === "business") {
      if (typeof value !== "number" || value < 0) return "business needs a value >= 0";
      if (typeof currency !== "string" || !ISO_CURRENCY.test(currency)) return "business needs an ISO 4217 currency";
      c = currency;
    }
    if (type === "resource" && (typeof value !== "number" || value <= 0)) return "resource needs a value > 0";

    rows.push({
      install_id: b.install, session_id: b.session, platform: b.platform, version: b.version,
      type, name: n, status: s, value: typeof value === "number" ? value : null,
      item: typeof item === "string" ? item : null, currency: c,
      ts, day: new Date(ts).toISOString().slice(0, 10),
    });
  }
  return { key: b.key, rows, ab };
}
