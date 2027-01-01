// Maywind SDK. No dependencies. Works on plain web, Capacitor (iOS/Android) and Electron.
//
//   import * as maywind from "./maywind.js";
//   maywind.init({ key: "pk_...", version: "1.0.0", endpoint: "https://your-maywind.example" });
//
//   maywind.progress("level-1", "complete", score);
//   maywind.design("shop:open");                    // any custom event, optional number
//   maywind.purchase("coin_pack", 1.99, "USD");     // real money
//   maywind.earn("coins", 50, "level_reward");      // in-game currency in ...
//   maywind.spend("coins", 200, "powerup");         // ... and out
//   maywind.error("Boss fight crashed");
//
//   const speed = maywind.config("level6_wind_speed", 1);   // remote config: change it in the admin, no new build
//   maywind.onConfig(() => applySettings());                 // called when fresh values arrive
//   maywind.variant("level6_difficulty");                    // "control" | "easier" | null
//
//   maywind.playable();                              // the game can be played: sends the time since init, once per session
//   maywind.optOut(true); // no requests from here on, clears queued events, remembered across launches
//
// Load time, web vitals and frame rate are measured in the browser and sent by themselves; init({ performance: false }) turns that off.
// The OS and whether the game runs in a browser or as an installed app (Electron, Capacitor, Tauri) are detected.
//
// This is the reference SDK: the Rust, Swift, Godot and C++ SDKs are ports of it, held to sdk/contract.json.

import {
	type AdAction,
	AUTOMATED,
	CONTROL,
	cleanDetail,
	cleanMessage,
	configQuery,
	eventQuery,
	type Fields,
	FLUSH_INTERVAL_MS,
	leadingRun,
	MAX_BATCH_BYTES,
	MAX_EVENTS,
	MAX_FIELD_TEXT,
	NEW_SESSION_AFTER_MS,
	PATHS,
	PERF_BOOT,
	type Platform,
	type ProgressStatus,
	problem,
	queueOverflow,
	type Runtime,
	retryTicks,
	type Severity,
	STORAGE,
	sourceOf,
	TS_SDK_VERSION,
	variantFor,
	type WireBatch,
	type WireEvent,
} from "./wire.ts";

/** This SDK's own version (set in wire.ts), sent as `ts/<SDK_VERSION>` on every batch. Bump it with sdk/README.md, whose "SDK version"
 *  line a test checks. It is not the game's version and not package.json's. */
export const SDK_VERSION = TS_SDK_VERSION;

// The install id and the opt-out are the player's on this browser, and work before init. The game's data is kept per
// key from init (<name>:<key>), so games sharing an origin never send each other's events or use each other's config;
// entries under the bare names, from before, are left unread.
const { install: ID, optOut: OFF } = STORAGE;
let Q: string = STORAGE.queue;
let CFG: string = STORAGE.config;
let AB: string = STORAGE.ab;
let SRC: string = STORAGE.source;

export type Options = {
	key: string;
	version: string;
	previousKeys?: string[]; // the game's earlier keys, newest first: what they saved here moves to this one
	endpoint: string; // your deployment; without one init warns and nothing is sent
	flushInterval?: number; // ms, default 10000
	errors?: boolean; // capture uncaught browser errors and rejections; default true
	performance?: boolean; // measure web vitals, load time and frame rate; default true
	automated?: boolean; // send from a crawler's or a test's browser too; default false
};

type Event = WireEvent & { s: string; v: string }; // queued with the session and version it happened in
type Variant = { name: string; weight: number; values: Record<string, unknown> };
type Remote = { v: number; values: Record<string, unknown>; experiments: { id: string; variants: Variant[] }[] };

let opts: (Options & Required<Omit<Options, "previousKeys" | "automated">>) | null = null;
let where: { platform: Platform; runtime: Runtime } = { platform: "other", runtime: "browser" };
let queue: Event[] = [];
let seq = 0; // the next event number in this session
let session = "";
let sessionStart = 0;
let bootStart = 0; // performance.now() when this session started
let bootSent = false;
let hiddenAt = 0;
let sending = false;
let failures = 0; // failed sends in a row
let ticks = 0; // flush intervals since the last send
let inFlight: Event[] = []; // what flush is waiting on a reply for
let warned = false;
let values: Record<string, unknown> = {};
let assigned: Record<string, string> = {};
let source: string | null = null; // where this player came from on their first visit, when that is known
const listeners = new Set<() => void>();
let resolveReady: () => void;

/** Resolves once the first remote config download has finished or failed, or at once for a player who opted out. Never
 *  rejects. */
export const ready: Promise<void> = new Promise((r) => {
	resolveReady = r;
});

// Storage can be blocked (private mode) or full: then nothing is kept, and reading gives null.
const attempt = <T>(use: () => T): T | null => {
	try {
		return use();
	} catch {
		return null;
	}
};
const store = {
	get: (k: string) => attempt(() => localStorage.getItem(k)),
	set: (k: string, v: string) => attempt(() => localStorage.setItem(k, v)),
	del: (k: string) => attempt(() => localStorage.removeItem(k)),
};

// Encoded JSON in bytes, as the batch and queue budgets count it.
const bytes = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).length;
// Each queued event's size as saved, worked out once.
const savedBytes = new WeakMap<Event, number>();
const sizeOf = (e: Event) => savedBytes.get(e) ?? savedBytes.set(e, bytes(e)).get(e)!;

const randomId = () =>
	Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
// The choice kept for this page too, so it holds where storage refuses to keep it (private mode, or full).
let off = false;
const optedOut = () => off || store.get(OFF) === "1";
// Another tab may have opted out while this one was sending: then the queue is not saved again.
const save = () => (optedOut() ? store.del(Q) : store.set(Q, JSON.stringify(queue)));

// The id kept for this page too, so it stays the same where storage refuses to keep it (private mode).
let kept = "";

/** This install's id: random, made on first use and kept in the browser's storage, and sent with every batch. Show it
 *  where a player can copy it (a settings or privacy screen) so they can ask you to erase what this install sent:
 *  the game's Setup page in the admin erases an install by this id. Works before init and while opted out. */
export function installId(): string {
	let id = store.get(ID) || kept;
	if (!id) {
		id = randomId();
		store.set(ID, id);
	}
	kept = id;
	return id;
}

// The OS from what the browser says: the client hint where there is one (Chromium), else the user agent. Order
// matters: Android's user agent says Linux, and an iPhone's says "like Mac OS X".
const HINTS: Record<string, Platform> = {
	Android: "android",
	iOS: "ios",
	Windows: "windows",
	macOS: "macos",
	Linux: "linux",
};
type Nav = {
	userAgent?: string;
	userAgentData?: { platform?: string };
	maxTouchPoints?: number;
	webdriver?: boolean;
};
const nav = (): Nav => (typeof navigator === "undefined" ? {} : navigator);
function osOf(n: Nav): Platform {
	const hint = n.userAgentData?.platform;
	if (hint) return HINTS[hint] ?? "other";
	const ua = n.userAgent ?? "";
	if (/Android/.test(ua)) return "android";
	if (/iPhone|iPad|iPod/.test(ua)) return "ios";
	if (/Windows/.test(ua)) return "windows";
	// iPadOS Safari says it is a Mac; a Mac has no touch screen.
	if (/Macintosh|Mac OS X/.test(ua)) return (n.maxTouchPoints ?? 0) > 1 ? "ios" : "macos";
	if (/CrOS/.test(ua)) return "other";
	if (/Linux|X11/.test(ua)) return "linux";
	return "other";
}

function detect(): { platform: Platform; runtime: Runtime } {
	const g = globalThis as {
		Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
		__TAURI_INTERNALS__?: unknown;
	};
	if (g.Capacitor?.isNativePlatform?.()) {
		const p = g.Capacitor.getPlatform?.();
		return { platform: p === "ios" || p === "android" ? p : osOf(nav()), runtime: "app" };
	}
	const app = /Electron\//.test(nav().userAgent ?? "") || g.__TAURI_INTERNALS__ !== undefined;
	return { platform: osOf(nav()), runtime: app ? "app" : "browser" };
}

function push(e: Omit<Event, "ts" | "s" | "v" | "n">) {
	if (!opts || optedOut()) return;
	// The server refuses a whole batch for one bad event, so an event it would refuse is dropped here, by the same rule.
	const why = problem(e);
	if (why) return console.warn(`maywind: dropped a ${e.type} event: ${why}`, e);
	const fields = e.fields && Object.keys(e.fields).length ? { ...e.fields } : undefined;
	if (fields) {
		for (const key of Object.keys(fields)) {
			const value = fields[key];
			if (typeof value === "string") fields[key] = value.replace(CONTROL, " ").slice(0, MAX_FIELD_TEXT);
		}
	}
	queue.push({ ...e, fields, n: seq++, ts: Date.now(), s: session, v: opts.version });
	// The newest events within MAX_QUEUE and MAX_QUEUE_BYTES: storage is small, and the oldest matter least.
	const drop = queueOverflow(queue.map(sizeOf));
	if (drop) queue = queue.slice(drop);
	save();
}

function startSession() {
	session = randomId();
	seq = 0; // n counts events within a session, so two tabs or processes (each with its own session) never share a key
	sessionStart = Date.now();
	bootStart = performance.now();
	bootSent = false;
	push({ type: "session_start" });
}

// --- remote config and A/B variants

function applyRemote(r: Remote) {
	values = { ...r.values };
	assigned = {};
	for (const exp of r.experiments ?? []) {
		const name = variantFor(installId(), exp);
		assigned[exp.id] = name;
		Object.assign(values, exp.variants.find((v) => v.name === name)?.values);
	}
	listeners.forEach((cb) => {
		try {
			cb();
		} catch (e) {
			console.error(e);
		}
	});
}

// The request carries the install id, so there is none for a player who opted out: optOut(false) makes it instead.
let configSkipped = false;
async function loadConfig() {
	configSkipped = optedOut();
	if (configSkipped) return resolveReady();
	try {
		const res = await fetch(
			`${opts!.endpoint}${PATHS.config}?${configQuery({ key: opts!.key, install: installId(), ...where, version: opts!.version })}`,
		);
		if (res.ok) {
			const r = (await res.json()) as Remote;
			store.set(CFG, JSON.stringify(r));
			applyRemote(r);
		}
	} catch {
		/* offline: keep the cached copy */
	}
	resolveReady();
}

/** A remote config value, or `fallback` when the key is not set (or nothing has been downloaded yet). */
export function config<T>(key: string, fallback: T): T {
	return key in values ? (values[key] as T) : fallback;
}

/** Runs `cb` whenever config values arrive or change. Returns a function that stops listening. */
export function onConfig(cb: () => void): () => void {
	listeners.add(cb);
	return () => listeners.delete(cb);
}

/** The A/B variant this install is in, or null when the experiment is not running. */
export function variant(experiment: string): string | null {
	return assigned[experiment] ?? null;
}

// --- performance: web vitals and frame rate, measured by the browser and sent when the page is hidden

const vitals: Record<string, number> = {};
let vitalsSent = false,
	frames = 0,
	slowFrames = 0,
	frameMs = 0,
	lastFrame = 0;

// The fields read from the browser's performance entries; which ones exist depends on the entry type.
type Entry = PerformanceEntry & { value: number; hadRecentInput?: boolean; interactionId?: number };
function watch(type: string, each: (e: Entry) => void, more = {}) {
	if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return false;
	new PerformanceObserver((list) => (list.getEntries() as Entry[]).forEach(each)).observe({
		type,
		buffered: true,
		...more,
	});
	return true;
}

function measure() {
	if (typeof PerformanceObserver === "undefined") return;
	try {
		watch("paint", (e) => {
			if (e.name === "first-contentful-paint") vitals.fcp = e.startTime;
		});
		watch("largest-contentful-paint", (e) => {
			vitals.lcp = e.startTime;
		}); // the last candidate is the one that counts
		// Layout shift: the worst burst of shifts (under 1 s apart, 5 s at most), leaving out ones the player's own input caused.
		let burst = 0,
			first = 0,
			last = 0;
		if (
			watch("layout-shift", (e) => {
				if (e.hadRecentInput) return;
				if (e.startTime - last > 1000 || e.startTime - first > 5000) {
					burst = 0;
					first = e.startTime;
				}
				last = e.startTime;
				burst += e.value;
				vitals.cls = Math.max(vitals.cls, burst);
			})
		)
			vitals.cls = 0;
		// ponytail: the slowest interaction. The standard drops one outlier per 50 interactions; do that if long sessions skew it.
		watch(
			"event",
			(e) => {
				if (e.interactionId) vitals.inp = Math.max(vitals.inp ?? 0, e.duration);
			},
			{ durationThreshold: 40 },
		);
	} catch {
		/* an observer this browser refuses: send what the others measure */
	}
	if (typeof requestAnimationFrame !== "function") return;
	const frame = (t: number) => {
		if (lastFrame) {
			frames++;
			frameMs += t - lastFrame;
			if (t - lastFrame > 50) slowFrames++;
		}
		lastFrame = t;
		requestAnimationFrame(frame);
	};
	requestAnimationFrame(frame);
}

function reportPerformance() {
	const send = (name: string, value: number) => push({ type: "perf", name, value: Math.round(value * 1000) / 1000 });
	if (!vitalsSent) {
		// page-load numbers go once; the page is hidden many times
		vitalsSent = true;
		const nav = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
		if (nav?.responseStart) vitals.ttfb = nav.responseStart;
		if (nav?.loadEventEnd) vitals.load = nav.loadEventEnd;
		for (const name in vitals) send(name, vitals[name]);
	}
	// Frame rate over the stretch the page was visible, once there is about a second of it.
	if (frames >= 60) {
		send("fps", (frames * 1000) / frameMs);
		send("slow_frames", (slowFrames / frames) * 100);
	}
	frames = slowFrames = frameMs = lastFrame = 0; // lastFrame 0: the hidden time is not a frame
}

// --- sending

// The leading run of events that share a session and version (the server takes one of each per batch), within the
// byte budget a keepalive request allows.
function nextBatch(q: Event[]) {
	const first = q[0];
	const wire: WireEvent[] = q.slice(0, MAX_EVENTS).map(({ s, v, ...e }) => e);
	// Variants are reported once, and again only if they change.
	const ab = JSON.stringify(assigned);
	const reportAb = ab !== "{}" && ab !== store.get(AB);
	const batch: WireBatch = {
		key: opts!.key,
		install: installId(),
		session: first.s,
		platform: where.platform,
		runtime: where.runtime,
		version: first.v,
		events: [],
		sdk: `ts/${SDK_VERSION}`,
		...(source ? { source } : {}),
		...(reportAb ? { ab: assigned } : {}),
	};
	const n = leadingRun(
		wire.map((e, i) => ({ s: q[i].s, v: q[i].v, bytes: bytes(e) })),
		bytes(batch),
	);
	batch.events = wire.slice(0, n);
	return { n, body: JSON.stringify(batch), ab: reportAb ? ab : null };
}

// A keepalive request outlives the page, but the browser refuses one over 64 KiB: a bigger body (one event over the
// budget) goes without it.
const post = (url: string, body: string) =>
	fetch(url, {
		method: "POST",
		body,
		headers: { "content-type": "text/plain" },
		keepalive: new TextEncoder().encode(body).length <= MAX_BATCH_BYTES,
	});

/** Sends queued events. Failed sends stay queued and are retried later: on the next flush, launch, or by the timer, which
 *  waits longer after each failure. */
export async function flush(): Promise<void> {
	if (!opts || sending || optedOut()) return;
	sending = true;
	ticks = 0;
	try {
		while (queue.length && !optedOut()) {
			const { n, body, ab } = nextBatch(queue);
			const done = queue.slice(0, n);
			inFlight = done;
			const res = await post(`${opts.endpoint}${PATHS.events}?${eventQuery(opts.key)}`, body);
			if (res.status >= 500 || res.status === 429) {
				failures++;
				break; // retry later
			}
			failures = 0;
			queue = queue.filter((e) => !done.includes(e)); // sent, or refused for good (4xx); flushNow may have run meanwhile
			// A refusal is nearly always a setup mistake (wrong key, odd version string): say so once, where a developer looks.
			if (!res.ok && !warned) {
				warned = true;
				console.warn("maywind: the server refused events:", await res.text().catch(() => res.status));
			}
			if (ab && res.ok) store.set(AB, ab);
			save();
		}
	} catch {
		failures++; // offline: keep the queue
	} finally {
		sending = false;
		inFlight = [];
	}
}

// Page is going away or to the background: send what we have without waiting for a reply. Nothing leaves the queue
// here: a beacon gives no reply, so the events stay saved until a normal flush has them confirmed, and the Worker
// stores a resent event once (by its session and n).
function flushNow() {
	if (!opts || optedOut()) return;
	// What flush is already sending is on a keepalive request of its own. An event saved before events had an n can't
	// be told from a resent copy, so only a normal flush sends it, once, and then drops it from the queue.
	let rest = queue.filter((e) => !inFlight.includes(e) && e.n !== undefined);
	const url = `${opts.endpoint}${PATHS.events}?${eventQuery(opts.key)}`;
	while (rest.length) {
		const { n, body } = nextBatch(rest);
		if (!navigator.sendBeacon?.(url, new Blob([body], { type: "text/plain" }))) post(url, body).catch(() => {});
		rest = rest.slice(n);
	}
	save();
}

function onVisibility() {
	if (document.visibilityState === "hidden") {
		hiddenAt = Date.now();
		if (opts!.performance) reportPerformance();
		push({ type: "session_end", value: hiddenAt - sessionStart });
		flushNow();
	} else if (hiddenAt && Date.now() - hiddenAt > NEW_SESSION_AFTER_MS) {
		startSession();
		void loadConfig().then(flush);
	}
}

// A key with a lone surrogate cannot be put in a URL: encodeURIComponent throws on it, and a send must never throw.
function encodable(s: string): boolean {
	try {
		encodeURIComponent(s);
		return true;
	} catch {
		return false;
	}
}

// The entry `name` of this game. After a key change, one saved under an earlier key moves here, unless there is one.
function entry(name: string, o: Options): string {
	const own = `${name}:${o.key}`;
	const old = o.previousKeys?.map((k) => `${name}:${k}`).find((k) => store.get(k) !== null);
	if (old && store.get(own) === null) {
		const saved = store.get(old)!;
		store.del(old); // first, so storage that is nearly full has room for it
		store.set(own, saved);
	}
	return own;
}

// This visit's source: sourceOf, from what the browser says.
function visitSource(): string {
	const link = attempt(() => new URLSearchParams(location.search).get("utm_source")) ?? "";
	return sourceOf(
		link,
		attempt(() => new URL(document.referrer).hostname) ?? "",
		attempt(() => location.hostname) ?? "",
	);
}

export function init(o: Options): void {
	if (opts) return;
	if (!o.key || !o.version || !encodable(o.key)) throw new Error("maywind.init needs key and version");
	// The type asks for an endpoint, but a build variable that isn't set gets here as undefined, and must not stop the game.
	const why = !o.endpoint
		? "init needs endpoint, your deployment's address. Nothing is sent without it."
		: !o.automated && (nav().webdriver || AUTOMATED.test(nav().userAgent ?? ""))
			? "a program runs this browser (a crawler or a test), so nothing is sent. init({ automated: true }) sends."
			: null;
	if (why) {
		console.warn(`maywind: ${why}`);
		resolveReady(); // no config is coming: a game waiting for it goes on with its fallbacks
		return;
	}
	opts = { flushInterval: FLUSH_INTERVAL_MS, performance: true, errors: true, ...o };
	where = detect();
	opts.endpoint = opts.endpoint.replace(/\/+$/, "");
	Q = entry(STORAGE.queue, o);
	CFG = entry(STORAGE.config, o);
	AB = entry(STORAGE.ab, o);
	SRC = entry(STORAGE.source, o);
	source = store.get(SRC);
	// The game keeps its queue (an empty one too) and its config here from the first visit on: with neither, this is it.
	// A player who opted out has no queue either, so theirs is not guessed.
	if (!source && where.runtime === "browser" && !optedOut() && store.get(Q) === null && store.get(CFG) === null) {
		source = visitSource();
		store.set(SRC, source);
	}
	if (optedOut()) store.del(Q); // opting out before init couldn't: the key wasn't known
	// ponytail: one saved queue per game, so two open tabs overwrite each other's saved queue (a batch both send is stored once, by session and n). Key it per tab if that shows up.
	try {
		// Without its damaged events: one could stop the game, or take the batch it is in down with it.
		const saved: Event[] = JSON.parse(store.get(Q) ?? "[]");
		queue = saved.filter((e) => e && !problem(e) && Number.isInteger(e.ts));
	} catch {
		/* damaged: start empty */
	}
	try {
		const cached = store.get(CFG);
		if (cached) applyRemote(JSON.parse(cached));
	} catch {
		/* bad cache: wait for a fresh copy */
	}
	startSession();
	if (opts.performance) measure();
	if (opts.errors && typeof window !== "undefined") captureErrors();
	const every = opts.flushInterval;
	setInterval(() => {
		if (++ticks >= retryTicks(failures, every)) void flush();
	}, every);
	addEventListener("pagehide", flushNow);
	// The browser tells a tab what the game's other tabs store: a choice made in one holds in all of them.
	addEventListener("storage", (e) => {
		if (e.key !== OFF) return;
		if (e.newValue) queue = [];
		else resume();
	});
	document.addEventListener("visibilitychange", onVisibility);
	void loadConfig().then(flush);
}

// A rolling minute shared by both listeners. Catch reporting failures, including getters on rejection reasons,
// so they cannot escape into the browser's error handlers and report themselves again.
function captureErrors() {
	let reporting = false;
	let times: number[] = [];
	const capture = (read: () => { message: string; stack?: unknown }) => {
		if (reporting || optedOut()) return;
		reporting = true;
		try {
			const now = Date.now();
			times = times.filter((time) => now - time < 60_000);
			if (times.length >= 10) return;
			times.push(now);
			const { message, stack } = read();
			error(message, "error", undefined, typeof stack === "string" ? stack : undefined);
		} catch {
			/* reporting must never become another uncaught error */
		} finally {
			reporting = false;
		}
	};
	window.addEventListener("error", (event) => {
		if (event.message === "Script error." && !event.error) return;
		capture(() => ({ message: event.message, stack: event.error?.stack }));
	});
	window.addEventListener("unhandledrejection", (event) =>
		capture(() => {
			// Rejection reasons can be any value; only strings from message/stack go on the wire.
			const reason: unknown = event.reason;
			const value = reason as { message?: unknown; stack?: unknown } | null | undefined;
			return { message: typeof value?.message === "string" ? value.message : String(reason), stack: value?.stack };
		}),
	);
}

// --- events

/** Progress through a stage or level. `value` is optional: a score, or seconds taken. */
export function progress(stage: string, status: ProgressStatus, value?: number, fields?: Fields): void {
	push({ type: "progress", name: stage, status, value, fields });
}

/** A custom event, e.g. design("shop:open") or design("boss:damage", 120). Names: letters, digits and _ . : / - up to 64 chars. */
export function design(name: string, value?: number, fields?: Fields): void {
	push({ type: "design", name, value, fields });
}

/** A real-money purchase. `amount` is in whole currency units (1.99), `currency` an ISO code ("USD"). `where` is optional: "shop", "level_fail". */
export function purchase(item: string, amount: number, currency: string, where?: string, fields?: Fields): void {
	push({ type: "business", name: item, value: amount, currency: currency.toUpperCase(), item: where, fields });
}

/** In-game currency given to the player, e.g. earn("coins", 50, "level_reward"). */
export function earn(currency: string, amount: number, from?: string, fields?: Fields): void {
	push({ type: "resource", name: currency, status: "source", value: amount, item: from, fields });
}

/** In-game currency the player spent, e.g. spend("coins", 200, "powerup"). */
export function spend(currency: string, amount: number, on?: string, fields?: Fields): void {
	push({ type: "resource", name: currency, status: "sink", value: amount, item: on, fields });
}

/** An ad event. `revenue` is optional, in your main currency, if the ad network reports it. */
export function ad(
	placement: string,
	action: AdAction,
	o: { network?: string; revenue?: number } = {},
	fields?: Fields,
): void {
	push({ type: "ad", name: placement, status: action, value: o.revenue, item: o.network, fields });
}

/** Report an error; fields keeps its original third position, with optional stack detail fourth. */
export function error(message: string, severity: Severity = "error", fields?: Fields, detail?: string): void {
	push({
		type: "error",
		name: cleanMessage(String(message)),
		status: severity,
		fields,
		detail: detail ? cleanDetail(detail) || undefined : undefined,
	});
}

/** Call when the game can be played (menu shown, first level loaded). Sends the time since start, once per session. */
export function playable(): void {
	if (!opts || bootSent) return;
	bootSent = true;
	push({ type: "perf", name: PERF_BOOT, value: Math.round((performance.now() - bootStart) * 1000) / 1000 });
}

/** true: make no more requests and drop queued events (remembered). false: resume. Works before init, which then makes
 *  no request at all. */
export function optOut(out = true): void {
	if (out) {
		off = true;
		queue = [];
		store.del(Q); // first, so storage that is nearly full has room for the choice
		store.set(OFF, "1");
	} else if (optedOut()) {
		store.del(OFF);
		resume();
	}
}

function resume() {
	off = false;
	if (!opts) return;
	startSession();
	if (configSkipped) void loadConfig().then(flush);
}

export function isOptedOut(): boolean {
	return optedOut();
}
