// Maywind SDK. No dependencies. Works on plain web, Capacitor (iOS/Android) and Electron.
//
//   import * as maywind from "./maywind.js";
//   maywind.init({ key: "pk_...", version: "1.0.0" });
//   maywind.progress("level-1", "complete");
//   maywind.design("shop:buy", 50);
//   maywind.error("Boss fight crashed");
//   maywind.optOut(true); // stops sending and clears queued events, remembered across launches

// The one default address. Pass `endpoint` to use your own deployment.
const DEFAULT_ENDPOINT = "https://in.maywind.app";
const MAX_QUEUE = 500;
const BATCH = 100;
const NEW_SESSION_AFTER_MS = 5 * 60 * 1000;
const Q = "mw_q", ID = "mw_id", OFF = "mw_off";

export type Platform = "web" | "ios" | "android" | "steam";
export type Options = {
  key: string;
  version: string;
  platform?: Platform; // auto-detected for Capacitor; pass "steam" from Electron builds
  endpoint?: string;
  flushInterval?: number; // ms, default 10000
};

type Event = { type: string; name?: string; status?: string; value?: number; ts: number; s: string; v: string };

let opts: Required<Options> | null = null;
let queue: Event[] = [];
let session = "";
let sessionStart = 0;
let hiddenAt = 0;
let sending = false;

const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode or full */ } },
  del: (k: string) => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
const save = () => store.set(Q, JSON.stringify(queue));
const optedOut = () => store.get(OFF) === "1";

function detectPlatform(): Platform {
  const cap = (globalThis as { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  const p = cap?.getPlatform?.();
  return p === "ios" || p === "android" ? p : "web";
}

const NAME = /^[A-Za-z0-9_.:/-]{1,64}$/;

function push(e: Omit<Event, "ts" | "s" | "v">) {
  if (!opts || optedOut()) return;
  // The server rejects a whole batch for one bad event, so drop bad ones here.
  if ((e.type === "progress" || e.type === "design") && !NAME.test(e.name ?? "")) return console.warn("maywind: bad event name", e.name);
  if (e.value !== undefined && !Number.isFinite(e.value)) return console.warn("maywind: bad value", e.value);
  queue.push({ ...e, ts: Date.now(), s: session, v: opts.version });
  if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
  save();
}

function startSession() {
  session = randomId();
  sessionStart = Date.now();
  push({ type: "session_start" });
}

// Sends the leading run of events that share a session (the server takes one session per batch).
function nextBatch() {
  const first = queue[0];
  let n = 0;
  while (n < queue.length && n < BATCH && queue[n].s === first.s && queue[n].v === first.v) n++;
  const events = queue.slice(0, n).map(({ s, v, ...e }) => e);
  const body = JSON.stringify({ key: opts!.key, install: installId(), session: first.s, platform: opts!.platform, version: first.v, events });
  return { n, body };
}

function installId() {
  let id = store.get(ID);
  if (!id) { id = randomId(); store.set(ID, id); }
  return id;
}

/** Sends queued events. Failed sends stay queued and are retried on the next flush or launch. */
export async function flush(): Promise<void> {
  if (!opts || sending || optedOut()) return;
  sending = true;
  try {
    while (queue.length) {
      const { n, body } = nextBatch();
      const res = await fetch(`${opts.endpoint}/v1/e`, { method: "POST", body, headers: { "content-type": "text/plain" }, keepalive: true });
      if (res.status >= 500 || res.status === 429) break; // retry later
      const done = queue.slice(0, n);
      queue = queue.filter((e) => !done.includes(e)); // sent, or rejected for good (4xx); flushNow may have run meanwhile
      save();
    }
  } catch {
    // offline: keep the queue
  } finally {
    sending = false;
  }
}

// Page is going away or to the background: send what we have without waiting for a reply.
function flushNow() {
  if (!opts || !queue.length || optedOut()) return;
  while (queue.length) {
    const { n, body } = nextBatch();
    const url = `${opts.endpoint}/v1/e`;
    const sent = navigator.sendBeacon?.(url, new Blob([body], { type: "text/plain" }));
    if (!sent) { fetch(url, { method: "POST", body, headers: { "content-type": "text/plain" }, keepalive: true }).catch(() => {}); }
    queue = queue.slice(n);
  }
  save();
}

function onVisibility() {
  if (document.visibilityState === "hidden") {
    hiddenAt = Date.now();
    push({ type: "session_end", value: hiddenAt - sessionStart });
    flushNow();
  } else if (hiddenAt && Date.now() - hiddenAt > NEW_SESSION_AFTER_MS) {
    startSession();
  }
}

export function init(o: Options): void {
  if (opts) return;
  if (!o.key || !o.version) throw new Error("maywind.init needs key and version");
  opts = { platform: detectPlatform(), endpoint: DEFAULT_ENDPOINT, flushInterval: 10000, ...o };
  opts.endpoint = opts.endpoint.replace(/\/+$/, "");
  try { queue = JSON.parse(store.get(Q) ?? "[]"); } catch { queue = []; }
  startSession();
  setInterval(flush, opts.flushInterval);
  addEventListener("pagehide", flushNow);
  document.addEventListener("visibilitychange", onVisibility);
  void flush();
}

/** Progress through a stage or level. */
export function progress(stage: string, status: "start" | "complete" | "fail", value?: number): void {
  push({ type: "progress", name: stage, status, value });
}

/** A custom event, e.g. design("shop:buy", 50). Names: letters, digits and _ . : / - up to 64 chars. */
export function design(name: string, value?: number): void {
  push({ type: "design", name, value });
}

export function error(message: string): void {
  push({ type: "error", name: String(message).slice(0, 300) });
}

/** true: stop sending and drop queued events (remembered). false: resume. */
export function optOut(off = true): void {
  if (off) { store.set(OFF, "1"); queue = []; store.del(Q); }
  else { store.del(OFF); if (opts) startSession(); }
}

export function isOptedOut(): boolean {
  return optedOut();
}
