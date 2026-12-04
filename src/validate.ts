// Payload validation for the event endpoint. Only fields listed here are stored.
// The rules the SDK must also follow (names, platforms, statuses, batch size) live in sdk/wire.ts.
import {
	CONTROL,
	cleanDetail,
	cleanMessage,
	type Fields,
	isPlatform,
	isRuntime,
	MAX_BODY_BYTES,
	MAX_EVENTS,
	MAX_EXPERIMENTS,
	MAX_FIELD_TEXT,
	NAME,
	NAMED,
	problem,
	SDK_ID,
	STATUS,
} from "../sdk/wire.ts";
import type { EventRow } from "./db.ts";

export { MAX_BODY_BYTES, MAX_EVENTS };

const MAX_AGE_MS = 30 * 24 * 3600 * 1000; // offline queues can hold events this long
const MAX_SKEW_MS = 3600 * 1000;

export const ID = /^[A-Za-z0-9_-]{8,64}$/;
export const VERSION = /^[A-Za-z0-9._+-]{1,32}$/;

type Row = Omit<EventRow, "country" | "fp">; // the country comes from the request, not the payload

/** `sdk` is the batch's SDK id, or null when it sent none or a bad one: that never refuses a batch. */
export type Batch = { key: string; sdk: string | null; rows: Row[]; ab: [experiment: string, variant: string][] };

// Error messages are free text from any game client. Keep them printable and short so they can't smuggle
// control characters or hidden lines into logs, pages or an AI agent's context.
// Text from a request body: a string or number as written, anything else (an object, a list) as "",
// so "[object Object]" never becomes a game's or an experiment's name.
export const asText = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "");

// Returns the batch or an error message. One bad event rejects the whole batch (the SDK drops 4xx batches).
export function validate(body: unknown, now = Date.now()): Batch | string {
	if (!body || typeof body !== "object" || Array.isArray(body)) return "body must be an object";
	const b = body as Record<string, unknown>;
	if (typeof b.key !== "string" || b.key.length > 64) return "bad key";
	if (typeof b.install !== "string" || !ID.test(b.install)) return "bad install";
	if (typeof b.session !== "string" || !ID.test(b.session)) return "bad session";
	if (!isPlatform(b.platform)) return "bad platform";
	if (!isRuntime(b.runtime)) return "bad runtime";
	if (typeof b.version !== "string" || !VERSION.test(b.version)) return "bad version";
	if (!Array.isArray(b.events) || b.events.length === 0 || b.events.length > MAX_EVENTS)
		return `events must be 1-${MAX_EVENTS} items`;

	const ab: Batch["ab"] = [];
	if (b.ab !== undefined) {
		if (!b.ab || typeof b.ab !== "object" || Array.isArray(b.ab)) return "bad ab";
		const entries = Object.entries(b.ab as Record<string, unknown>);
		if (entries.length > MAX_EXPERIMENTS) return `ab: at most ${MAX_EXPERIMENTS} experiments`;
		for (const [exp, variant] of entries) {
			if (!NAME.test(exp) || typeof variant !== "string" || !NAME.test(variant)) return "bad ab";
			ab.push([exp, variant]);
		}
	}

	const rows: Row[] = [];
	for (const e of b.events as unknown[]) {
		if (!e || typeof e !== "object") return "bad event";
		const { type, name, status, value, item, currency, fields, detail, ts, n: seq } = e as Record<string, unknown>;
		const why = problem(e as Record<string, unknown>);
		// The order below matches what games have always been told: type, then time, then the rest.
		if (why === "bad event type") return why;
		if (typeof ts !== "number" || !Number.isInteger(ts) || ts < now - MAX_AGE_MS || ts > now + MAX_SKEW_MS)
			return "bad ts";
		if (why) return why;
		const t = type as string;
		const n = t === "error" ? cleanMessage(name as string) : NAMED.includes(t) ? (name as string) : null;
		const s = t === "error" ? ((status as string | undefined) ?? "error") : t in STATUS ? (status as string) : null;
		const c = t === "business" ? (currency as string) : null;

		rows.push({
			install_id: b.install,
			session_id: b.session,
			platform: b.platform,
			runtime: b.runtime,
			version: b.version,
			type: t,
			name: n,
			status: s,
			value: typeof value === "number" ? value : null,
			item: typeof item === "string" ? item : null,
			currency: c,
			detail: typeof detail === "string" ? cleanDetail(detail) || null : null,
			fields:
				fields && Object.keys(fields).length
					? JSON.stringify(
							Object.fromEntries(
								Object.entries(fields as Fields).map(([key, value]) => [
									key,
									typeof value === "string" ? value.replace(CONTROL, " ").slice(0, MAX_FIELD_TEXT) : value,
								]),
							),
						)
					: null,
			n: typeof seq === "number" ? seq : null,
			ts,
			day: new Date(ts).toISOString().slice(0, 10),
		});
	}
	return { key: b.key, sdk: typeof b.sdk === "string" && SDK_ID.test(b.sdk) ? b.sdk : null, rows, ab };
}
