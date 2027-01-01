// The SDK contract: what a game sends to POST /v1/e, and the rules every SDK follows to build it. The TS SDK and the
// Worker read it from this file (the SDK build inlines it; src/validate.ts imports it). The other SDKs (Rust, Swift,
// Godot, C++) can't import TypeScript: scripts/contract.ts writes it to sdk/contract.json, and their tests check
// themselves against that. Change a rule here, run `pnpm run contract`, and bring every SDK along in the same commit.
// Once games ship, they send this shape for good: from then on only ever add to it, or add /v2.

/** Where the SDKs send events and fetch remote config, under the game's endpoint. */
export const PATHS = { events: "/v1/e", config: "/v1/c" } as const;

/** The OS an install runs on, detected by the SDK. `other` for any OS not listed, so its events still count. */
export const PLATFORMS = ["ios", "android", "windows", "macos", "linux", "tvos", "visionos", "other"] as const;
export type Platform = (typeof PLATFORMS)[number];
export const isPlatform = (p: unknown): p is Platform => (PLATFORMS as readonly unknown[]).includes(p);
/** How the game reached the player: a web page, or anything installed (native, Electron, Capacitor, Tauri). */
export const RUNTIMES = ["browser", "app"] as const;
export type Runtime = (typeof RUNTIMES)[number];
export const isRuntime = (r: unknown): r is Runtime => (RUNTIMES as readonly unknown[]).includes(r);

/** What a program's browser says it is: a crawler, or a browser with no window. With `navigator.webdriver`, which a
 *  browser driven by a script sets, this is how the web SDKs tell it from a player's, and they make no request from it.
 *  Cubot makes phones. */
export const AUTOMATED = /(?:^|[^u])bot|crawl|spider|headless/i;

/** How many events an SDK keeps while it can't send; the oldest go first. */
export const MAX_QUEUE = 500;
/** How often an SDK sends what it has queued, in milliseconds. */
export const FLUSH_INTERVAL_MS = 10_000;
/** The longest an SDK waits before it tries to send again. */
export const RETRY_MAX_MS = 5 * 60 * 1000;
/** After how many flush intervals the timer sends again: the next one, or after failed sends in a row (offline, 429, 5xx)
 *  the 2nd, 4th, 8th..., at most RETRY_MAX_MS later. So an outage, or a day's quota used up, isn't met by every open game
 *  asking again every 10 seconds. A send the game asks for, or one made as it goes to the background, doesn't wait. */
export const retryTicks = (failures: number, intervalMs: number): number =>
	Math.max(1, Math.min(2 ** failures, Math.floor(RETRY_MAX_MS / intervalMs)));
/** Back after this long in the background, the game starts a new session and downloads the config again. */
export const NEW_SESSION_AFTER_MS = 5 * 60 * 1000;
/** Error messages are cut to this many characters. */
export const MAX_MESSAGE = 300;
export const MESSAGE_TOO_LONG = "Message too long to keep";
/** Error detail keeps stack lines and is cut to this many characters. */
export const MAX_DETAIL = 4000;
/** What an SDK keeps between launches, under these names: file names in a folder per game key elsewhere; on the web,
 *  localStorage keys, with queue, config and ab suffixed :<key> (install and optOut are per browser). A build with a
 *  new key names the earlier ones, and what was saved under them moves to it (init.previousKeys in contract.json). */
export const STORAGE = {
	queue: "mw_q",
	install: "mw_id",
	optOut: "mw_off",
	config: "mw_cfg",
	ab: "mw_ab",
	source: "mw_src",
} as const;
/** The event number `n`: it counts events within a session, starting at 0 when the SDK starts a session and going up
 *  by 1 per queued event, held in memory and stored with each queued event. A retried batch keeps its session, so it
 *  carries the same values and the Worker stores it once, by (project, install, session, n). Every process, tab and
 *  window draws its own random session id, so two of them never share a key. */
export const SEQ_RULE = "0 at the start of a session, +1 per event";

/** The `perf` event names every SDK shares: time from start to the first playable moment (milliseconds), and resident
 *  memory (megabytes, one decimal; native SDKs only). */
export const PERF_BOOT = "boot";
export const PERF_MEMORY = "memory_mb";

/** Names of events, stages, items and experiments: letters, digits and _ . : / - up to 64 characters. */
export const NAME = /^[A-Za-z0-9_.:/-]{1,64}$/;

/** A batch's install and session ids as the Worker accepts them (the SDKs make 32 hex characters); also how the admin
 *  checks an install id before erasing it. */
export const INSTALL_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** The TS SDK's own version. The SDK exports it as `SDK_VERSION`; the Worker compares the versions it has seen with it. */
export const TS_SDK_VERSION = "2.0.0";

/** What a batch's `sdk` says: the SDK's name, a slash, and its own version (not the game's). */
export const SDK_ID = /^(ts|rust|swift|godot|cpp)\/[0-9A-Za-z.+-]{1,20}$/;

/** The most events one batch may carry. */
export const MAX_EVENTS = 100;

/** The most named values an event may carry. */
export const MAX_FIELDS = 16;
/** Field strings are cut to this many characters before queueing and storage. */
export const MAX_FIELD_TEXT = 100;
/** The most bytes the event endpoint reads from one request whose URL carries the key (`/v1/e?k=<key>`). */
export const MAX_BODY_BYTES = 4_194_304;
/** The cap for a request without `?k=` (builds from before it): the key is only known after the body is read, so it
 *  stays at the limit those builds were made for. Every SDK now sends `?k=`. */
export const LEGACY_BODY_BYTES = 65_536;
/** The most bytes of encoded JSON (UTF-8) one batch may take. A browser refuses a keepalive request (sendBeacon, or
 *  fetch with keepalive) over 64 KiB, so every batch stays under that with room to spare. */
export const MAX_BATCH_BYTES = 60_000;
/** The most bytes of encoded JSON (UTF-8) the saved queue may take, as well as MAX_QUEUE events; the oldest go first. */
export const MAX_QUEUE_BYTES = 1_000_000;

// Every byte but A-Z a-z 0-9 - _ . ~ becomes %XX (upper-case hex), so each port's own encoder gives the same bytes.
const enc = (s: string): string =>
	encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The query of a config request, `k=…&i=…&p=…&r=…&v=…`: the key and who is asking, in this order, URL-encoded. */
export const configQuery = (o: {
	key: string;
	install: string;
	platform: Platform;
	runtime: Runtime;
	version: string;
}): string => `k=${enc(o.key)}&i=${enc(o.install)}&p=${enc(o.platform)}&r=${enc(o.runtime)}&v=${enc(o.version)}`;
/** The query of an event post: the key, so the Worker can look it up and rate-limit before reading the body. */
export const eventQuery = (key: string): string => `k=${enc(key)}`;
export type Fields = Record<string, string | number | boolean>;

/** The statuses each event type takes. Types not listed here take none. */
export const STATUS = {
	progress: ["start", "complete", "fail"],
	resource: ["source", "sink"],
	ad: ["show", "click", "reward", "fail"],
	error: ["info", "warning", "error", "critical"],
} as const;
export type ProgressStatus = (typeof STATUS.progress)[number];
export type AdAction = (typeof STATUS.ad)[number];
export type Severity = (typeof STATUS.error)[number];

// Characters that never belong in an error message: control characters and line separators.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what this finds
export const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
// A truncated token may be a private path without its closing separator. Drop it before redaction.
export const boundErrorText = (s: string, limit: number): string => {
	const cut = s.slice(0, 2 * limit);
	let end = cut.length;
	if (s.length > 2 * limit) while (end > 0 && !/\s/.test(cut[end - 1])) end--;
	return cut.slice(0, end);
};

// A home folder followed by a path separator: its name is up to 64 characters, spaces allowed, but never a line
// break, a separator, a colon, a double quote or a parenthesis, so it can't run on into the next path or out of the
// quotes and brackets around it. Followed by a quote, `)`, whitespace or the end instead, it is the folder itself, and
// its name has no spaces. Every quantifier is bounded and nothing repeats a repeat, so the work stays linear.
const FOLDER = String.raw`[^\\/\n:"()]{1,64}`;
const AT_END = String.raw`[^\\/\s'")]{1,64}(?=['")\s]|$)`;
const WINDOWS = String.raw`[a-z]:[\\/]Users[\\/](?:(${FOLDER})[\\/]|${AT_END})`;
const FILE_HOME = new RegExp(`file:///${WINDOWS}`, "gi");
const WINDOWS_HOME = new RegExp(WINDOWS, "gi");
const UNIX_HOME = new RegExp(`/(?:Users|home)/(?:${FOLDER}(?=/)|${AT_END})`, "g");

// A URL runs to whitespace, `)` included, so a `)` can't end it before its query. Before its query, a scheme ends it
// (R2-39): a URL joined to it or nested in its path starts there, as a new match, and loses its own credentials. After
// the query nothing splits. The match never backtracks, and the scheme check looks at most 35 characters ahead, so the
// work stays linear.
const SCHEME = String.raw`[a-z][a-z0-9+.-]{0,31}:\/\/`;
const URL_TEXT = new RegExp(String.raw`${SCHEME}(?:(?!${SCHEME})[^\s?#])*(?:[?#]\S*)?`, "gi");

// R2-38, one scan. The authority runs from `://` to the first `/`; the query starts at the first `?` or `#`. An `@` in
// the authority at or after that start can't be told apart from an `@` in a query, so all of the URL goes. Otherwise
// credentials go, through the last `@` of the authority, and then the query and fragment.
const redactURL = (url: string): string => {
	const host = url.indexOf("://") + 3;
	let query = -1;
	let at = -1;
	let i = host;
	for (; i < url.length && url[i] !== "/"; i++) {
		if (url[i] === "@") {
			if (query >= 0) return `${url.slice(0, host)}redacted`;
			at = i;
		} else if (query < 0 && (url[i] === "?" || url[i] === "#")) query = i;
	}
	// No query in the authority: it starts in the path, if anywhere.
	for (; query < 0 && i < url.length; i++) if (url[i] === "?" || url[i] === "#") query = i;
	return url.slice(0, host) + url.slice(at < 0 ? host : at + 1, query < 0 ? url.length : query);
};

// Query strings, fragments and credentials leave URLs; home folders become `~`. Run on bounded text only.
export const redact = (s: string): string =>
	s
		.replace(URL_TEXT, redactURL)
		.replace(FILE_HOME, (_, folder?: string) => (folder ? "file://~/" : "file://~"))
		.replace(WINDOWS_HOME, (_, folder?: string) => (folder ? "~\\" : "~"))
		.replace(UNIX_HOME, "~");

/** Error messages share detail's privacy rules but keep only one printable, short line. */
export const cleanMessage = (s: string): string => {
	const cleaned = redact(boundErrorText(s, MAX_MESSAGE).replace(CONTROL, " ")).trim().slice(0, MAX_MESSAGE);
	// Cleaning dropped a real message (one long token): keep the event, with a stand-in the fingerprint can group.
	return cleaned === "" && s.replace(CONTROL, " ").trim() !== "" ? MESSAGE_TOO_LONG : cleaned;
};

/** Preserve stack lines and tabs, normalize line endings, and remove other controls before cutting. */
export const cleanDetail = (s: string): string =>
	redact(
		boundErrorText(s, MAX_DETAIL)
			.replace(/\r\n?|[\u2028\u2029]/g, "\n")
			// biome-ignore lint/suspicious/noControlCharactersInRegex: strip controls while preserving stack lines and tabs
			.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, " "),
	).slice(0, MAX_DETAIL);

export const EVENT_TYPES = [
	"session_start",
	"session_end",
	"progress",
	"design",
	"error",
	"business",
	"resource",
	"ad",
	"perf",
];
/** The event types that carry a name. An error carries a message instead; session events carry neither. */
export const NAMED = ["progress", "design", "business", "resource", "ad", "perf"];

/** Why the Worker would refuse this event, or null when it is fine. The SDK asks before queueing, because one
 *  refused event takes its whole batch with it. `ts` is not judged here: only the Worker knows the time. */
export const problem = (e: {
	type?: unknown;
	name?: unknown;
	status?: unknown;
	value?: unknown;
	item?: unknown;
	currency?: unknown;
	fields?: unknown;
	detail?: unknown;
	n?: unknown;
}): string | null => {
	const { type, name, status, value, item, currency, fields, detail, n } = e;
	if (typeof type !== "string" || !EVENT_TYPES.includes(type)) return "bad event type";
	if (n !== undefined && (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)) return "bad n";
	if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) return "bad value";
	if (item !== undefined && (typeof item !== "string" || !NAME.test(item))) return "bad item";
	if (NAMED.includes(type) && (typeof name !== "string" || !NAME.test(name))) return "bad name";
	const allowed = (STATUS as Record<string, readonly string[] | undefined>)[type];
	// An error with no status is an "error".
	if (
		allowed &&
		!(type === "error" && status === undefined) &&
		(typeof status !== "string" || !allowed.includes(status))
	)
		return "bad status";
	if (type === "error" && (typeof name !== "string" || !name.replace(CONTROL, " ").trim())) return "bad error message";
	if (detail !== undefined) {
		if (type !== "error") return "detail is only for errors";
		if (typeof detail !== "string") return "bad detail";
	}
	if (type === "business") {
		if (typeof value !== "number" || value < 0) return "business needs a value >= 0";
		if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return "business needs an ISO 4217 currency";
	}
	if (type === "resource" && (typeof value !== "number" || value <= 0)) return "resource needs a value > 0";
	// A measurement the SDK takes itself: a web vital in milliseconds, a layout-shift score, a frame rate.
	if (type === "perf" && (typeof value !== "number" || value < 0)) return "perf needs a value >= 0";
	if (fields !== undefined) {
		if (!fields || typeof fields !== "object" || Array.isArray(fields)) return "bad field value";
		const entries = Object.entries(fields);
		if (entries.length > MAX_FIELDS) return "too many fields";
		for (const [key, value] of entries) {
			if (!NAME.test(key)) return "bad field name";
			if (
				typeof value !== "string" &&
				typeof value !== "boolean" &&
				(typeof value !== "number" || !Number.isFinite(value))
			)
				return "bad field value";
		}
	}
	return null;
};

/** The most running experiments one batch may report, and so the most a game may run at once. */
export const MAX_EXPERIMENTS = 10;

export type WireEvent = {
	type: string;
	name?: string;
	status?: string;
	value?: number;
	item?: string;
	currency?: string;
	fields?: Fields;
	detail?: string;
	/** The event's number within its session (see SEQ_RULE). Events without one are never deduplicated. */
	n?: number;
	ts: number;
};
export type WireBatch = {
	key: string;
	install: string;
	session: string;
	platform: Platform;
	runtime: Runtime;
	version: string;
	events: WireEvent[];
	ab?: Record<string, string>; // experiment -> variant, sent when it changes
	/** Which SDK and version built the batch, e.g. "ts/1.0.0" (see SDK_ID). The Worker ignores a bad one. */
	sdk?: string;
	/** Where a web player came from on their first visit (sourceOf), the same in every batch. The Worker ignores a bad one. */
	source?: string;
};

/** Where a web player came from: the link's utm_source, else the site that linked here (only its host), else "direct",
 *  which a page of the game's own site (`host`) is too. Lower case, and cut to a NAME. */
export const sourceOf = (campaign: string, referrer: string, host: string): string => {
	const clean = (s: string) =>
		s
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9_.:/-]+/g, "_")
			.slice(0, 64);
	const site = (s: string) => s.replace(/^www\./, "");
	return clean(campaign) || (site(referrer) === site(host) ? "" : clean(site(referrer))) || "direct";
};

/** How many events from the front of the queue go in the next batch: the leading run that shares a session and a
 *  version (the Worker takes one of each per batch), at most MAX_EVENTS, and no more than fit in MAX_BATCH_BYTES.
 *  `bytes` is an event's encoded JSON as sent and `overhead` the batch's with no events, so k events take overhead,
 *  their bytes and k - 1 commas. The first event always goes: one over the budget goes alone. */
export const leadingRun = (queue: { s: string; v: string; bytes: number }[], overhead: number): number => {
	let n = 0;
	let size = overhead - 1;
	while (n < queue.length && n < MAX_EVENTS && queue[n].s === queue[0].s && queue[n].v === queue[0].v) {
		size += queue[n].bytes + 1;
		if (n > 0 && size > MAX_BATCH_BYTES) break;
		n++;
	}
	return n;
};

/** How many of the oldest events to drop so the saved queue keeps within MAX_QUEUE events and MAX_QUEUE_BYTES of
 *  encoded JSON: `[`, the events joined by commas, `]`. `bytes` is each event's JSON as saved, oldest first. */
export const queueOverflow = (bytes: number[]): number => {
	let drop = Math.max(0, bytes.length - MAX_QUEUE);
	let size = 1;
	for (let i = drop; i < bytes.length; i++) size += bytes[i] + 1;
	while (size > MAX_QUEUE_BYTES) size -= bytes[drop++] + 1;
	return drop;
};

// FNV-1a: a stable hash, so an install always lands in the same variant without the server knowing who it is.
// Over UTF-16 code units; install ids and experiment ids are ASCII, so hashing UTF-8 bytes gives the same number.
// The Worker also buckets installs for config rollouts with it (src/targeting.ts); the SDKs never do.
export const fnv1a = (s: string) => {
	let h = 2166136261;
	for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
	return h >>> 0;
};

export type Experiment = { id: string; variants: { name: string; weight: number }[] };
/** The variant an install gets in an experiment: a point on the weights, picked by the hash of install and experiment. */
export const variantFor = (install: string, exp: Experiment): string => {
	const total = exp.variants.reduce((n, v) => n + v.weight, 0);
	let x = (fnv1a(`${install}:${exp.id}`) / 4294967296) * total;
	const chosen =
		exp.variants.find((v) => {
			x -= v.weight;
			return x < 0;
		}) ?? exp.variants[0];
	return chosen.name;
};
