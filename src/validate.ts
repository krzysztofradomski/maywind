// Payload validation for the event endpoint. Only fields listed here are stored.
// The rules the SDK must also follow (names, platforms, statuses, batch size) live in sdk/wire.ts.
import {
	CONTROL,
	cleanDetail,
	cleanMessage,
	type Fields,
	INSTALL_ID,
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
import { MAX_AGE_MS, MAX_SKEW_MS } from "./refusals.ts";

export { MAX_BODY_BYTES, MAX_EVENTS };

/** Install and session ids (sdk/wire.ts). */
export const ID = INSTALL_ID;
// An SDK's own version, as semver: a batch from a build with anything else is not counted under its id, so the health
// page's list of SDKs can't grow without bound.
const SDK_VERSION = /^\d+\.\d+\.\d+([-+][0-9A-Za-z.]+)?$/;
export const VERSION = /^[A-Za-z0-9._+-]{1,32}$/;

type Row = Omit<EventRow, "country" | "fp" | "source">; // the country comes from the request, not the payload

/** `sdk` is the batch's SDK id and `source` where its player came from, or null when it sent none or a bad one: that never
 *  refuses a batch. */
export type Batch = {
	key: string;
	sdk: string | null;
	source: string | null;
	rows: Row[];
	ab: [experiment: string, variant: string][];
};

/** Why a batch was refused. `key` is the batch's key when it sent one that is a string (it may not be a game's).
 *  `reason` is what the health page counts it as (`error` says "bad ts" for a time too old or too far ahead; the
 *  reason says which). `index` and `event` point at the offending event, null for a fault in the batch itself. */
export type Refusal = {
	error: string;
	reason: string;
	key: string | null;
	index: number | null;
	event: unknown;
};

// Error messages are free text from any game client. Keep them printable and short so they can't smuggle
// control characters or hidden lines into logs, pages or an AI agent's context.
// Text from a request body: a string or number as written, anything else (an object, a list) as "",
// so "[object Object]" never becomes a game's or an experiment's name.
export const asText = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "");

// Returns the batch or why it was refused. One bad event rejects the whole batch (the SDK drops 4xx batches).
export function validate(body: unknown, now = Date.now()): Batch | Refusal {
	const refuse = (error: string, key: string | null = null, index: number | null = null, event?: unknown): Refusal => ({
		error,
		reason: error,
		key,
		index,
		event,
	});
	if (!body || typeof body !== "object" || Array.isArray(body)) return refuse("body must be an object");
	const b = body as Record<string, unknown>;
	if (typeof b.key !== "string" || b.key.length > 64) return refuse("bad key");
	const key = b.key;
	const fail = (error: string) => refuse(error, key);
	if (typeof b.install !== "string" || !ID.test(b.install)) return fail("bad install");
	if (typeof b.session !== "string" || !ID.test(b.session)) return fail("bad session");
	if (!isPlatform(b.platform)) return fail("bad platform");
	if (!isRuntime(b.runtime)) return fail("bad runtime");
	if (typeof b.version !== "string" || !VERSION.test(b.version)) return fail("bad version");
	if (!Array.isArray(b.events) || b.events.length === 0 || b.events.length > MAX_EVENTS)
		return fail(`events must be 1-${MAX_EVENTS} items`);

	const ab: Batch["ab"] = [];
	if (b.ab !== undefined) {
		if (!b.ab || typeof b.ab !== "object" || Array.isArray(b.ab)) return fail("bad ab");
		const entries = Object.entries(b.ab as Record<string, unknown>);
		if (entries.length > MAX_EXPERIMENTS) return fail(`ab: at most ${MAX_EXPERIMENTS} experiments`);
		for (const [exp, variant] of entries) {
			if (!NAME.test(exp) || typeof variant !== "string" || !NAME.test(variant)) return fail("bad ab");
			ab.push([exp, variant]);
		}
	}

	const rows: Row[] = [];
	for (const [index, e] of (b.events as unknown[]).entries()) {
		const bad = (error: string, reason = error) => ({ ...refuse(error, key, index, e), reason });
		if (!e || typeof e !== "object") return bad("bad event");
		const { type, name, status, value, item, currency, fields, detail, ts, n: seq } = e as Record<string, unknown>;
		const why = problem(e as Record<string, unknown>);
		// The order below matches what games have always been told: type, then time, then the rest.
		if (why === "bad event type") return bad(why);
		if (typeof ts !== "number" || !Number.isInteger(ts)) return bad("bad ts");
		if (ts < now - MAX_AGE_MS) return bad("bad ts", "old timestamp");
		if (ts > now + MAX_SKEW_MS) return bad("bad ts", "too far in the future");
		if (why) return bad(why);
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
	return {
		key: b.key,
		sdk: typeof b.sdk === "string" && SDK_ID.test(b.sdk) && SDK_VERSION.test(b.sdk.split("/")[1]) ? b.sdk : null,
		source: typeof b.source === "string" && NAME.test(b.source) ? b.source : null,
		rows,
		ab,
	};
}
