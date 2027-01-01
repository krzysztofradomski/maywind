// Segments: a set of rules that picks installs ("payers on Windows", "started this week"). Every metric can be narrowed
// to one (Ctx.segment in metrics.ts).
//   checkSegment    reads a definition from outside (the API, MCP) and refuses anything it can't compile, saying how to fix it
//   compileSegment  turns a checked definition into one SELECT over the inst and ev views
//   checkFunnel     reads a custom funnel (its steps are the same matchers) the same way; metrics.ts runs it
// No text from a definition ever reaches the SQL: every value is a named parameter (:sg0, :sg1, ...), and the few words
// a rule chooses (a column, an operator) are looked up in the constant tables below, never copied from the rule.

import { NAME, STATUS } from "../sdk/wire.ts";

// session_start is every launch of the game (it takes no name or status): what "any return" means in retention.
export const MATCHER_TYPES = ["session_start", "progress", "design", "business", "resource", "ad", "error"] as const;
export type Matcher = {
	type: (typeof MATCHER_TYPES)[number];
	/** Exact, or a prefix when it ends in "*" ("level-*"). The prefix is compared literally: % and _ are plain characters.
	 *  A name ending in * is always a prefix, so an error message that really ends in * can't be matched exactly. */
	name?: string;
	status?: string;
};
export type Rule =
	| {
			kind: "attr";
			attr: "platform" | "runtime" | "version" | "country" | "source";
			op: "is" | "is_not";
			values: string[];
	  }
	| { kind: "first_seen"; within_days?: number; from?: string; to?: string }
	| { kind: "did"; event: Matcher; min?: number; max?: number; within_days?: number }
	| { kind: "did_not"; event: Matcher; within_days?: number }
	/** Spent: the sum of an install's purchases. Without a currency the amounts are added up as they are, across
	 *  currencies (4.99 USD + 500 JPY = 504.99), with no conversion. */
	| { kind: "spent"; op: ">=" | "<"; amount: number; currency?: string }
	/** Played: how long an install played, in seconds: its sessions' lengths added up, each from its start to its end or
	 *  its last error (a crash can keep the end from arriving). */
	| { kind: "played"; op: ">=" | "<"; seconds: number }
	/** Field: did a matching event whose field compares so. > and < match only fields stored as numbers. = and != are
	 *  strict about type: the text "50" is not the number 50. */
	| { kind: "field"; event: Matcher; field: string; op: "=" | "!=" | ">" | "<"; value: string | number };
export type SegmentDef = { match: "all" | "any"; rules: Rule[] };

export class SegmentError extends Error {}

const MAX_RULES = 10;
/** The most saved segments one chart compares side by side: a line each. */
export const MAX_COMPARED = 4;
/** The most values one compiled segment may bind. D1 takes at most 100 per statement, and a metric's own query needs
 *  some of them (its filters, period and names). */
export const MAX_SEGMENT_VALUES = 40;
const MAX_VALUES = 20;
const MAX_WITHIN_DAYS = 365;
/** How far back a did, did not, spent, played or field rule without within_days looks: this many days before the period's last
 *  day, so no rule reads a game's whole history (R3-25). */
export const DEFAULT_LOOKBACK_DAYS = 365;
const MAX_TEXT = 500; // error messages are free text; everything else is a NAME
/** The most bytes of JSON one event matcher sent from outside may take (retention's start and back, a widget's):
 *  far more than a matcher needs, and checked before the text is parsed. */
export const MAX_MATCHER_BYTES = 1024;

// The SQL each choice stands for. A rule picks a key; only these strings are written into the query.
// Platform, runtime and version are what the install started on (as the filters read them); a country the edge did
// not give, and a source the SDK did not, is "unknown", as in breakdowns.
const ATTR_SQL = {
	platform: "platform",
	runtime: "runtime",
	version: "version",
	country: "COALESCE(country, 'unknown')",
	source: "COALESCE(source, 'unknown')",
} as const;
const ATTR_OP = { is: "IN", is_not: "NOT IN" } as const;
const SUM_OP = { ">=": ">=", "<": "<" } as const; // what spent and played compare their sum with
const FIELD_OP = { "=": "=", "!=": "!=", ">": ">", "<": "<" } as const;
const KINDS = ["attr", "first_seen", "did", "did_not", "spent", "played", "field"] as const;

// --- checking

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
/** A real calendar day as YYYY-MM-DD: one that round-trips, so 2026-13-01 and 2026-02-31 are not. */
export const isDate = (v: unknown): v is string =>
	typeof v === "string" &&
	/^\d{4}-\d{2}-\d{2}$/.test(v) &&
	!Number.isNaN(Date.parse(v)) &&
	new Date(v).toISOString().startsWith(v);
const isWhole = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number =>
	typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const oneOf = <T extends string>(v: unknown, list: readonly T[]): v is T =>
	typeof v === "string" && (list as readonly string[]).includes(v);

/** Reads a segment definition from outside. Returns a clean copy (unknown keys dropped) or throws a SegmentError that
 *  says what to change. */
export function checkSegment(def: unknown): SegmentDef {
	if (!isObj(def)) throw new SegmentError('A segment is an object like { "match": "all", "rules": [...] }.');
	if (!oneOf(def.match, ["all", "any"] as const)) throw new SegmentError('match must be "all" or "any".');
	if (!Array.isArray(def.rules)) throw new SegmentError("rules must be a list of rules.");
	if (def.rules.length === 0) throw new SegmentError("Add at least one rule.");
	if (def.rules.length > MAX_RULES)
		throw new SegmentError(`A segment has at most ${MAX_RULES} rules; drop some or split it in two.`);
	const out: SegmentDef = {
		match: def.match,
		rules: def.rules.map((r: unknown, i) => {
			try {
				return checkRule(r);
			} catch (e) {
				throw e instanceof SegmentError ? new SegmentError(`Rule ${i + 1}: ${e.message}`) : e;
			}
		}),
	};
	const n = Object.keys(compileSegment(out).values).length;
	if (n > MAX_SEGMENT_VALUES)
		throw new SegmentError(
			`A segment may use at most ${MAX_SEGMENT_VALUES} values and this one uses ${n}: drop a rule, or the name, status, min, max or within_days of a did rule.`,
		);
	return out;
}

const fail = (why: string): never => {
	throw new SegmentError(why);
};

function checkWithin(r: Obj): { within_days?: number } {
	if (r.within_days === undefined) return {};
	if (!isWhole(r.within_days, 1, MAX_WITHIN_DAYS))
		fail(`within_days must be a whole number from 1 to ${MAX_WITHIN_DAYS}.`);
	return { within_days: r.within_days as number };
}

function checkRule(r: unknown): Rule {
	if (!isObj(r)) return fail(`each rule is an object with a kind (${KINDS.join(", ")}).`);
	switch (r.kind) {
		case "attr": {
			if (!oneOf(r.attr, Object.keys(ATTR_SQL) as (keyof typeof ATTR_SQL)[]))
				return fail("attr must be platform, runtime, version, country or source.");
			if (!oneOf(r.op, ["is", "is_not"] as const)) return fail('op must be "is" or "is_not".');
			if (!Array.isArray(r.values) || r.values.length < 1 || r.values.length > MAX_VALUES)
				return fail(`values must be a list of 1 to ${MAX_VALUES} values.`);
			const values = r.values.map((v: unknown) =>
				typeof v === "string" && v.length <= 64 ? v : fail('values must be text, like "ios" or "US".'),
			);
			return { kind: "attr", attr: r.attr, op: r.op, values };
		}
		case "first_seen": {
			if (r.within_days === undefined && r.from === undefined && r.to === undefined)
				return fail("give within_days, from or to.");
			for (const k of ["from", "to"] as const)
				if (r[k] !== undefined && !isDate(r[k])) fail(`${k} must be a date as YYYY-MM-DD.`);
			const from = r.from as string | undefined,
				to = r.to as string | undefined;
			if (from && to && from > to) fail(`from (${from}) is after to (${to}); swap them.`);
			return { kind: "first_seen", ...checkWithin(r), ...(from ? { from } : {}), ...(to ? { to } : {}) };
		}
		case "did": {
			const event = checkMatcher(r.event);
			if (r.min !== undefined && !isWhole(r.min, 1))
				fail("min must be a whole number of at least 1 (use did_not for players who never did it).");
			const least = (r.min as number | undefined) ?? 1;
			if (r.max !== undefined && !isWhole(r.max, least)) fail(`max must be a whole number of at least min (${least}).`);
			return {
				kind: "did",
				event,
				...(r.min !== undefined ? { min: r.min as number } : {}),
				...(r.max !== undefined ? { max: r.max as number } : {}),
				...checkWithin(r),
			};
		}
		case "did_not":
			return { kind: "did_not", event: checkMatcher(r.event), ...checkWithin(r) };
		case "spent": {
			if (!oneOf(r.op, Object.keys(SUM_OP) as (keyof typeof SUM_OP)[])) return fail('op must be ">=" or "<".');
			if (typeof r.amount !== "number" || !Number.isFinite(r.amount))
				return fail("amount must be a number, like 4.99.");
			if (r.currency !== undefined && (typeof r.currency !== "string" || !/^[A-Z]{3}$/.test(r.currency)))
				return fail('currency must be an ISO 4217 code, like "USD".');
			return {
				kind: "spent",
				op: r.op,
				amount: r.amount,
				...(r.currency !== undefined ? { currency: r.currency as string } : {}),
			};
		}
		case "played": {
			if (!oneOf(r.op, Object.keys(SUM_OP) as (keyof typeof SUM_OP)[])) return fail('op must be ">=" or "<".');
			if (typeof r.seconds !== "number" || !Number.isFinite(r.seconds) || r.seconds <= 0)
				return fail("seconds must be a number over 0, like 10.");
			return { kind: "played", op: r.op, seconds: r.seconds };
		}
		case "field": {
			const event = checkMatcher(r.event);
			if (typeof r.field !== "string" || !NAME.test(r.field))
				return fail("field must be a field name: letters, digits and _ . : / - (up to 64).");
			if (!oneOf(r.op, Object.keys(FIELD_OP) as (keyof typeof FIELD_OP)[]))
				return fail("op must be one of =, !=, >, <.");
			const v = r.value;
			if (!((typeof v === "string" && v.length <= MAX_TEXT) || (typeof v === "number" && Number.isFinite(v))))
				return fail("value must be text or a number.");
			if ((r.op === ">" || r.op === "<") && typeof v !== "number")
				return fail(`${r.op} compares numbers; give value as a number.`);
			return { kind: "field", event, field: r.field, op: r.op, value: v };
		}
		default:
			return fail(`kind must be one of ${KINDS.join(", ")}.`);
	}
}

/** Reads an event matcher from outside (a rule, a funnel step, retention's start and return events). Returns a clean
 *  copy or throws a SegmentError that says what to change. */
export function checkMatcher(m: unknown): Matcher {
	if (!isObj(m)) return fail('event must be an object like { "type": "design", "name": "shop:open" }.');
	if (!oneOf(m.type, MATCHER_TYPES)) return fail(`event type must be one of ${MATCHER_TYPES.join(", ")}.`);
	const out: Matcher = { type: m.type };
	if (m.type === "session_start" && m.name !== undefined)
		return fail("a session_start event takes no name; leave name out.");
	if (m.name !== undefined) {
		if (m.name === "*") return fail("leave name out to match every name.");
		const base = typeof m.name === "string" ? m.name.replace(/\*$/, "") : "";
		const ok = m.type === "error" ? base.trim().length > 0 && base.length <= MAX_TEXT : NAME.test(base);
		if (!ok)
			return fail(
				m.type === "error"
					? `event name must be an error message of 1 to ${MAX_TEXT} characters (end it with * for a prefix).`
					: "event name must be letters, digits and _ . : / - (up to 64), with an optional * at the end for a prefix.",
			);
		out.name = m.name as string;
	}
	if (m.status !== undefined) {
		const allowed = (STATUS as Record<string, readonly string[] | undefined>)[m.type];
		if (!allowed) return fail(`a ${m.type} event takes no status; leave status out.`);
		if (!oneOf(m.status, allowed)) return fail(`status of a ${m.type} event is one of ${allowed.join(", ")}.`);
		out.status = m.status;
	}
	return out;
}

// --- compiling

// Puts a value under the next free name prefix0, prefix1, ... and returns its placeholder.
function slot(values: Record<string, unknown>, prefix: string, value: unknown) {
	let i = 0;
	while (Object.hasOwn(values, `${prefix}${i}`)) i++;
	values[`${prefix}${i}`] = value;
	return `:${prefix}${i}`;
}

/** SQL that is true for an event the matcher describes. Its values go into `values` under prefix0, prefix1, ...;
 *  `alias` qualifies the columns (alias.name). A name ending in * is a literal prefix: substr, never LIKE. */
export function matcherSql(m: Matcher, prefix: string, values: Record<string, unknown>, alias?: string): string {
	const col = (c: string) => (alias ? `${alias}.${c}` : c);
	const parts = [`${col("type")} = ${slot(values, prefix, m.type)}`];
	if (m.name !== undefined) {
		if (m.name.endsWith("*")) {
			const p = slot(values, prefix, m.name.slice(0, -1));
			parts.push(`substr(${col("name")}, 1, length(${p})) = ${p}`);
		} else parts.push(`${col("name")} = ${slot(values, prefix, m.name)}`);
	}
	if (m.status !== undefined) parts.push(`${col("status")} = ${slot(values, prefix, m.status)}`);
	return parts.join(" AND ");
}

const P = "sg";

// within_days counts back from :to, the period's last day, so a segment follows the period it is used with.
const within = (values: Record<string, unknown>, col: string, days: number | undefined) =>
	days === undefined ? [] : [`${col} > date(:to, ${slot(values, P, `-${days} day`)}) AND ${col} <= :to`];
// The days a rule that reads events looks at: within_days if it has one, else DEFAULT_LOOKBACK_DAYS. The default is
// a constant of this module, so it is written into the SQL and costs none of D1's 100 bound values.
const lookback = (values: Record<string, unknown>, days: number | undefined) =>
	days === undefined
		? `day > date(:to, '-${DEFAULT_LOOKBACK_DAYS} day') AND day <= :to`
		: within(values, "day", days)[0];

// A rule that groups events by install groups by +install_id: grouping by the bare column makes SQLite walk
// events_by_install, which is every event the game ever sent, instead of the type's index and a sort.
function ruleSql(r: Rule, v: Record<string, unknown>): string {
	switch (r.kind) {
		case "attr":
			// The whole list is one value (JSON), so a long list costs one of D1's 100 bound values, not twenty.
			return `${ATTR_SQL[r.attr]} ${ATTR_OP[r.op]} (SELECT value FROM json_each(${slot(v, P, JSON.stringify(r.values))}))`;
		case "first_seen": {
			const parts = within(v, "first_day", r.within_days);
			if (r.from !== undefined) parts.push(`first_day >= ${slot(v, P, r.from)}`);
			if (r.to !== undefined) parts.push(`first_day <= ${slot(v, P, r.to)}`);
			return parts.join(" AND ");
		}
		case "did": {
			const where = `${matcherSql(r.event, P, v)} AND ${lookback(v, r.within_days)}`;
			const having = [
				...(r.min !== undefined ? [`COUNT(*) >= ${slot(v, P, r.min)}`] : []),
				...(r.max !== undefined ? [`COUNT(*) <= ${slot(v, P, r.max)}`] : []),
			];
			return having.length
				? `install_id IN (SELECT install_id FROM ev WHERE ${where} GROUP BY +install_id HAVING ${having.join(" AND ")})`
				: `install_id IN (SELECT install_id FROM ev WHERE ${where})`;
		}
		case "did_not": {
			const where = `${matcherSql(r.event, P, v)} AND ${lookback(v, r.within_days)}`;
			return `install_id NOT IN (SELECT install_id FROM ev WHERE ${where})`;
		}
		case "spent": {
			// An install that never paid has spent 0, so "spent < 5" keeps it and "spent >= 0" is everyone.
			const cur = r.currency === undefined ? "" : ` AND currency = ${slot(v, P, r.currency)}`;
			return `install_id IN (SELECT i.install_id FROM inst i LEFT JOIN (SELECT install_id, SUM(value) AS s FROM ev WHERE type = 'business'${cur} AND ${lookback(v, undefined)} GROUP BY +install_id) p ON p.install_id = i.install_id WHERE COALESCE(p.s, 0) ${SUM_OP[r.op]} ${slot(v, P, r.amount)})`;
		}
		// Three types of event say how long a session was, found by their type: a fraction of what a game sends.
		case "played":
			return `install_id IN (SELECT i.install_id FROM inst i LEFT JOIN (SELECT install_id, SUM(ms) AS ms FROM (SELECT install_id, MAX(ts) - MIN(ts) AS ms FROM ev WHERE type IN ('session_start', 'session_end', 'error') AND ${lookback(v, undefined)} GROUP BY +install_id, session_id) GROUP BY install_id) p ON p.install_id = i.install_id WHERE COALESCE(p.ms, 0) ${SUM_OP[r.op]} ${slot(v, P, r.seconds)} * 1000)`;
		case "field": {
			// The path is a value too: $."key" (quoted, so a dotted key is one key, not a nested one).
			// > and < compare numbers only: in SQLite any text is greater than any number, so "lots" would be > 10.
			const path = slot(v, P, `$."${r.field}"`);
			const numeric = r.op === ">" || r.op === "<" ? ` AND json_type(fields, ${path}) IN ('integer', 'real')` : "";
			return `install_id IN (SELECT install_id FROM ev WHERE ${matcherSql(r.event, P, v)} AND ${lookback(v, undefined)}${numeric} AND json_extract(fields, ${path}) ${FIELD_OP[r.op]} ${slot(v, P, r.value)})`;
		}
	}
}

/** One SELECT of the install ids a checked segment matches, over the inst and ev views, with its values by name.
 *  It names :to (the period's last day) when a rule reads events or has within_days: the caller supplies it. */
export function compileSegment(def: SegmentDef): { sql: string; values: Record<string, unknown> } {
	const values: Record<string, unknown> = {};
	const where = def.rules.map((r) => `(${ruleSql(r, values)})`).join(def.match === "any" ? " OR " : " AND ");
	return { sql: `SELECT install_id FROM inst WHERE ${where}`, values };
}

// --- funnels

/** A custom funnel: events installs do in this order, each within window_hours of the first. Steps are matchers, so
 *  they compile through matcherSql like a segment's events do: no name ever reaches the SQL text.
 *  The window runs from an install's first step-1 event in the period; a later repeat of step 1 doesn't restart it
 *  (R3-16). Each step must come strictly later than the one before, so one event can't fill two steps, and two steps
 *  sent in the same millisecond don't chain. */
export type FunnelDef = { steps: Matcher[]; window_hours: number };

/** A funnel definition that can't be used. It is a SegmentError too, so the API answers it as a 400 the same way. */
export class FunnelError extends SegmentError {}

const MIN_STEPS = 2;
const MAX_STEPS = 10;
const MAX_WINDOW_HOURS = 720; // 30 days

/** Reads a funnel definition from outside. Returns a clean copy (unknown keys dropped) or throws a FunnelError that
 *  says what to change. */
export function checkFunnel(def: unknown): FunnelDef {
	if (!isObj(def))
		throw new FunnelError(
			'A funnel is an object like { "steps": [{ "type": "design", "name": "shop:open" }, { "type": "business" }], "window_hours": 24 }.',
		);
	if (!Array.isArray(def.steps)) throw new FunnelError("steps must be a list of events, in the order players do them.");
	if (def.steps.length < MIN_STEPS || def.steps.length > MAX_STEPS)
		throw new FunnelError(
			`A funnel has ${MIN_STEPS} to ${MAX_STEPS} steps; this one has ${def.steps.length}. Add or drop steps.`,
		);
	if (!isWhole(def.window_hours, 1, MAX_WINDOW_HOURS))
		throw new FunnelError(
			`window_hours must be a whole number of hours from 1 to ${MAX_WINDOW_HOURS}: how long after the first step the last may come.`,
		);
	const steps = def.steps.map((s: unknown, i) => {
		try {
			return checkMatcher(s);
		} catch (e) {
			throw e instanceof SegmentError ? new FunnelError(`Step ${i + 1}: ${e.message}`) : e;
		}
	});
	return { steps, window_hours: def.window_hours };
}

/** A query's own values with a segment's added. A name both use is a bug in the caller (two helpers claiming one
 *  name), so it throws instead of letting one silently replace the other. */
export function withSegmentValues(own: Record<string, unknown>, segment: Record<string, unknown>) {
	for (const name of Object.keys(segment))
		if (Object.hasOwn(own, name)) throw new Error(`segment value :${name} clashes with the query's own :${name}`);
	return { ...own, ...segment };
}
