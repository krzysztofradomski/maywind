// The wire format: what a game sends to POST /v1/e. The SDK builds it and the Worker checks it, and both read the
// rules from this file (the SDK build inlines it; src/validate.ts imports it).
// Shipped games send this shape for good: only ever add to it, or add /v2.

export const PLATFORMS = ["web", "ios", "android", "steam"] as const;
export type Platform = (typeof PLATFORMS)[number];
export const isPlatform = (p: unknown): p is Platform => (PLATFORMS as readonly unknown[]).includes(p);

/** Names of events, stages, items and experiments: letters, digits and _ . : / - up to 64 characters. */
export const NAME = /^[A-Za-z0-9_.:/-]{1,64}$/;

/** The most events one batch may carry. */
export const MAX_EVENTS = 100;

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
const TYPES = ["session_start", "session_end", "progress", "design", "error", "business", "resource", "ad", "perf"];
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
}): string | null => {
	const { type, name, status, value, item, currency } = e;
	if (typeof type !== "string" || !TYPES.includes(type)) return "bad event type";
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
	if (type === "business") {
		if (typeof value !== "number" || value < 0) return "business needs a value >= 0";
		if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return "business needs an ISO 4217 currency";
	}
	if (type === "resource" && (typeof value !== "number" || value <= 0)) return "resource needs a value > 0";
	// A measurement the SDK takes itself: a web vital in milliseconds, a layout-shift score, a frame rate.
	if (type === "perf" && (typeof value !== "number" || value < 0)) return "perf needs a value >= 0";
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
	ts: number;
};
export type WireBatch = {
	key: string;
	install: string;
	session: string;
	platform: Platform;
	version: string;
	events: WireEvent[];
	ab?: Record<string, string>; // experiment -> variant, sent when it changes
};
