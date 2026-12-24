// Runs the metrics in catalogue.ts. Every read goes through projectQuery, so it is scoped to one project.

import { EVENT_TYPES, NAME, PERF_BOOT, PERF_MEMORY, TS_SDK_VERSION } from "../sdk/wire.ts";
import { DIM_LABEL, type Dim, MAX_HOURLY_DAYS, METRIC, SEGMENTS, type Unit } from "./catalogue.ts";
import type { Experiment } from "./config.ts";
import { projectQueries, projectQuery, today } from "./db.ts";
import type { ErrorGroup, ErrorGroupDetail, ErrorStack, ErrorVersion } from "./error-types.ts";
import { compare, defaultPlan, type ExperimentResults, explain, type Verdict } from "./explain.ts";
import { ERROR_ID, legacyErrorId } from "./fingerprint.ts";
import {
	type Converter,
	CURRENCY_SETTING,
	converter,
	convertSql,
	factors,
	loadConversion,
	loadRates,
	reportingCurrency,
} from "./fx.ts";
import {
	compileSegment,
	type FunnelDef,
	type Matcher,
	matcherSql,
	type SegmentDef,
	withSegmentValues,
} from "./segments.ts";

/** The newest version of each SDK as of this Worker (kept here, not in sdk/wire.ts, which the web SDK carries), by its name in SDK_ID: what the admin's Setup page compares a
 *  game's SDKs with. A test holds each to its package's own version. */
export const SDK_VERSIONS: Record<string, string> = {
	ts: TS_SDK_VERSION,
	rust: "0.3.0",
	swift: "1.0.0",
	godot: "0.1.0",
	cpp: "0.3.0",
};

export type Filters = {
	from: string;
	to: string;
	platform?: string | null;
	runtime?: string | null;
	version?: string | null;
	country?: string | null;
	/** "hour" buckets a series by the UTC hour (only metrics flagged hourly, and ranges of at most MAX_HOURLY_DAYS). */
	grain?: Grain;
};
export type Grain = "day" | "hour";
// memo: set it to share identical queries between metrics run for the same request (the Overview runs a dozen).
export type Ctx = {
	db: D1Database;
	id: string;
	f: Filters;
	dim?: Dim | null;
	event?: string | null;
	/** Narrows every metric to the installs this segment matches (a checked definition: see checkSegment). */
	segment?: SegmentDef | null;
	/** The custom funnel's steps and window (a checked definition: see checkFunnel). Only custom_funnel reads it. */
	funnel?: FunnelDef | null;
	/** The events retention counts from and back to (checked matchers: see checkMatcher). Only event_retention reads it. */
	retention?: { start: Matcher; back: Matcher } | null;
	/** The name of an event field (checked against NAME by runMetric). field_value_dist reads it, and so does dim "field". */
	field?: string | null;
	/** The reporting currency revenue is converted into (src/fx.ts), or null to keep each currency apart. Left out, the
	 *  money metrics read the setting themselves (once per memo). */
	reporting?: string | null;
	memo?: Map<string, Promise<unknown[]>>;
};

export type SeriesResult = {
	kind: "series";
	unit: Unit;
	/** The buckets: "2026-12-03" days, or "2026-12-03T05" UTC hours with grain "hour". */
	days: string[];
	grain: Grain;
	series: { key: string; values: (number | null)[] }[];
	total: number | null;
	totalLabel: "total" | "avg per day" | "avg per hour" | "overall";
	note?: string;
};
export type CurveResult = {
	kind: "curve";
	unit: Unit;
	x: number[];
	series: { key: string; values: (number | null)[] }[];
	note?: string;
};
type CohortResult = {
	kind: "cohort";
	offsets: number[];
	cohorts: { day: string; size: number; values: (number | null)[] }[];
	average: (number | null)[];
};
export type TableResult = {
	kind: "table" | "funnel";
	columns: { key: string; title: string; unit?: Unit | "text" }[];
	rows: Record<string, string | number | null>[];
	note?: string;
};
/** How values spread: bars of equal width (linear) or equal ratio (log) between the 1st and 99th percentile. */
export type HistogramResult = {
	kind: "histogram";
	unit: Unit;
	bins: { from: number; to: number; n: number }[];
	median: number | null;
	p90: number | null;
	/** How many values there are (all of them, even when only HISTOGRAM_ROW_LIMIT feed the bins). */
	n: number;
	scale: "linear" | "log";
	note?: string;
};
/** Labelled points on two axes: n is how many installs stand behind a point. */
export type ScatterResult = {
	kind: "scatter";
	points: { key: string; x: number; y: number; n: number }[];
	x: { label: string; unit: Unit };
	y: { label: string; unit: Unit };
	note?: string;
};
export type Result = SeriesResult | CurveResult | CohortResult | TableResult | HistogramResult | ScatterResult;

export class MetricError extends Error {}

const DAY = 86400000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export { today };
export const addDays = (day: string, n: number) => iso(Date.parse(day) + n * DAY);
const dayList = (from: string, to: string) => {
	const out: string[] = [];
	for (let t = Date.parse(from); t <= Date.parse(to); t += DAY) out.push(iso(t));
	return out;
};
// Every bucket of the range, empty ones included, so a chart has no gaps: days, or 24 UTC hours a day up to the current
// hour (an hour not yet lived is not a zero, and would pull "avg per hour" down).
const buckets = (f: Filters) => {
	if (f.grain !== "hour") return dayList(f.from, f.to);
	const now = new Date().toISOString().slice(0, 13); // YYYY-MM-DDTHH, as the bucket SQL writes an hour
	return dayList(f.from, f.to)
		.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, "0")}`))
		.filter((h) => h <= now);
};
// SQL for the bucket an event falls in. Always select it as `day` and GROUP BY its position: ev has a column called
// day, which a GROUP BY day would mean instead of the hour.
const bucket = (c: Ctx, ts = "ts") =>
	c.f.grain === "hour" ? `strftime('%Y-%m-%dT%H', ${ts} / 1000, 'unixepoch')` : "day";

// f = the project's events narrowed by the filters; fi = its installs narrowed the same way (version = first version).
// With a segment, both keep only the installs in seg, so every metric respects it without a change of its own.
// Every query can use :platform, :runtime, :version, :country, :from and :to; pass anything else it needs by name.
const NARROW = SEGMENTS.map((s) => `(:${s} IS NULL OR ${s} = :${s})`).join(" AND ");
const scope = (seg?: string) => {
	const only = seg ? " AND install_id IN (SELECT install_id FROM seg)" : "";
	// MATERIALIZED: computed once per statement, not again at each place f, fi or the query reads it.
	return `WITH rng AS (SELECT :from AS d0, :to AS d1),${seg ? `\n  seg AS MATERIALIZED (${seg}),` : ""}
  f AS (SELECT * FROM ev WHERE ${NARROW}${only}),
  fi AS (SELECT * FROM inst WHERE ${NARROW}${only})`;
};
const SCOPE = scope();

function q<T = Record<string, number | string | null>>(c: Ctx, sql: string, more: Record<string, unknown> = {}) {
	const { platform = null, runtime = null, version = null, country = null, from, to } = c.f;
	const seg = c.segment ? compileSegment(c.segment) : null;
	// A key quoted into a json path, so a dotted name is one key; runMetric has checked it against NAME (no quote in it).
	const path = c.dim === "field" ? { dim_path: `$."${c.field}"` } : {};
	const values = withSegmentValues(
		{ platform, runtime, version, country, from, to, ...path, ...more },
		seg?.values ?? {},
	);
	const full = `${seg ? scope(seg.sql) : SCOPE} ${sql}`;
	// The whole SQL is in the key: two segments can share values (platform is "x", runtime is "x") and differ in SQL.
	return memoized(c, `${c.id}\n${full}\n${JSON.stringify(values)}`, () => projectQuery<T>(c.db, c.id, full, values));
}

// A read shared through the memo, when there is one: the first to ask runs it, the rest get its promise.
function memoized<T>(c: Ctx, key: string, run: () => Promise<T[]>): Promise<T[]> {
	if (!c.memo) return run();
	if (!c.memo.has(key)) c.memo.set(key, run());
	// The memo holds the rows of many reads; the key (the read's own SQL and values) says which shape these are.
	return c.memo.get(key) as Promise<T[]>;
}

// --- money in the reporting currency (src/fx.ts)

/** The reporting currency: the context's, or the setting's (read once per memo). */
async function reportingOf(c: Ctx): Promise<string | null> {
	if (c.reporting !== undefined) return c.reporting;
	const [value] = await memoized(c, `setting\n${CURRENCY_SETTING}`, async () => [await reportingCurrency(c.db)]);
	return value ?? null;
}

/** The converter for the days from `from` to `to` into the reporting currency, or null when none is set. */
async function fxOf(c: Ctx, from = c.f.from, to = c.f.to): Promise<Converter | null> {
	const target = await reportingOf(c);
	if (!target) return null;
	return converter(await memoized(c, `fx\n${from}\n${to}`, () => loadRates(c.db, from, to)), target);
}

/** The currency a purchase money metric's figures are in: the reporting currency, every currency converted into it, or
 *  without one the currency narrowed to (event) or the period's main one, as it is. */
export async function moneyIn(c: Ctx): Promise<{ currency: string; converted: boolean }> {
	const reporting = await reportingOf(c);
	return reporting ? { currency: reporting, converted: true } : { currency: await mainCurrency(c), converted: false };
}

/** The currency a money metric is narrowed to (event, like "USD"), or null for all of them. */
const picked = (c: Ctx) => (c.event && /^[A-Z]{3}$/.test(c.event) ? c.event : null);

/** The note naming the currencies left out of a converted figure, or undefined when none was. */
function leftOut(conv: Converter, missing: Iterable<string>): string | undefined {
	const list = [...new Set(missing)].sort();
	return list.length
		? `Left out: purchases in ${list.join(", ")}, which have no ECB exchange rate to convert them into ${conv.to}.`
		: undefined;
}

/** The purchases' currencies in the period that don't convert, for the note of a figure converted row by row. */
async function unconverted(c: Ctx, conv: Converter): Promise<string | undefined> {
	const rows = await q<{ currency: string }>(
		c,
		"SELECT currency FROM f WHERE type = 'business' AND day BETWEEN :from AND :to AND currency NOT IN (SELECT value FROM json_each(:fx_kept)) GROUP BY currency",
		{ fx_kept: JSON.stringify(conv.kept) },
	);
	return leftOut(
		conv,
		rows.map((r) => String(r.currency)),
	);
}

/** The values convertSql's CTE reads for the period, plus the narrowed currency when there is one. */
const fxValues = (c: Ctx, conv: Converter, from = c.f.from, to = c.f.to) => {
	const pick = picked(c);
	return { fx: factors(conv, dayList(from, to)), ...(pick ? { pick } : {}) };
};
const PICK = (c: Ctx) => (picked(c) ? " AND currency = :pick" : "");

/** A result with `note` added to the one it has. */
function withNote<R extends { note?: string }>(r: R, note: string | undefined): R {
	return note ? { ...r, note: r.note ? `${r.note} ${note}` : note } : r;
}

const DIM_SQL: Record<Dim, string> = {
	platform: "platform",
	runtime: "runtime",
	version: "version",
	country: "COALESCE(country, 'unknown')",
	name: "COALESCE(name, 'none')",
	status: "COALESCE(status, 'none')",
	item: "COALESCE(item, 'none')",
	// The key is a bound value (:dim_path, see q), never part of the SQL text. Numbers and text both become groups, as text.
	// json_extract turns true and false into 1 and 0, so a boolean is told apart by its type.
	field: `COALESCE(CASE json_type(fields, :dim_path) WHEN 'true' THEN 'true' WHEN 'false' THEN 'false'
    ELSE CAST(json_extract(fields, :dim_path) AS TEXT) END, 'none')`,
};
const ALL = "all";
const isSegment = (d: Dim | null | undefined): d is (typeof SEGMENTS)[number] =>
	!!d && (SEGMENTS as readonly string[]).includes(d);
const dimSql = (c: Ctx) => (c.dim ? DIM_SQL[c.dim] : `'${ALL}'`);

// key -> day -> value
type Grid = Map<string, Map<string, number>>;
const grid = (rows: { day: string | number | null; k: string | number | null; v: string | number | null }[]): Grid => {
	const g: Grid = new Map();
	for (const r of rows) {
		const k = String(r.k ?? ALL);
		if (!g.has(k)) g.set(k, new Map());
		g.get(k)!.set(String(r.day), Number(r.v ?? 0));
	}
	return g;
};

type Row3 = { day: string; k: string; v: number };

// Narrow by event name: exact, or a prefix ending in *.
function nameFilter(c: Ctx): { sql: string; values: Record<string, unknown> } {
	if (!c.event) return { sql: "", values: {} };
	const prefix = c.event.endsWith("*");
	return {
		sql: " AND (CASE WHEN :event_is_prefix THEN substr(name, 1, length(:event)) = :event ELSE name = :event END)",
		values: { event: prefix ? c.event.slice(0, -1) : c.event, event_is_prefix: prefix ? 1 : 0 },
	};
}

// The group a row falls in. A field's values are unbounded (a player id, a timestamp), so the 7 values with the most
// largest total of the metric's own aggregate over the period (rank: the rows and the aggregate to order by; a ratio
// ranks both halves by its denominator's, so they fold alike) keep their own group and the rest become "Other" here in SQL, which keeps a result to days x 8 rows. `cte` goes before the SELECT.
const MAX_FIELD_GROUPS = 7;
type Rank = { where: string; agg: string };
function groupSql(c: Ctx, rank: Rank, nf = "") {
	if (c.dim !== "field") return { cte: "", k: dimSql(c) };
	const v = DIM_SQL.field;
	return {
		cte: `, top AS (SELECT ${v} AS k FROM f WHERE day BETWEEN :from AND :to AND (${rank.where})${nf} GROUP BY 1 ORDER BY ${rank.agg} DESC, 1 LIMIT ${MAX_FIELD_GROUPS})`,
		k: `CASE WHEN ${v} IN (SELECT k FROM top) THEN ${v} ELSE 'Other' END`,
	};
}

async function evDaily(c: Ctx, agg: string, where: string, byName = false, rank: Rank = { where, agg }): Promise<Grid> {
	const nf = byName ? nameFilter(c) : { sql: "", values: {} };
	const g = groupSql(c, rank, nf.sql);
	return grid(
		await q<Row3>(
			c,
			`${g.cte} SELECT ${bucket(c)} AS day, ${g.k} AS k, ${agg} AS v FROM f WHERE day BETWEEN :from AND :to AND (${where})${nf.sql} GROUP BY 1, 2`,
			nf.values,
		),
	);
}

async function sessionDaily(c: Ctx): Promise<{ n: Grid; len: Grid; bad: Grid }> {
	const dim = isSegment(c.dim) ? `MIN(${DIM_SQL[c.dim]})` : `'${ALL}'`;
	const rows = await q<{ day: string; k: string; n: number; len: number; bad: number }>(
		c,
		`, s AS (SELECT ${bucket(c, "MIN(ts)")} AS day, ${dim} AS k, MAX(ts) - MIN(ts) AS len,
               MAX(type = 'error' AND status IN ('error', 'critical')) AS bad
             FROM f WHERE day BETWEEN :from AND :to GROUP BY session_id)
     SELECT day, k, COUNT(*) AS n, SUM(len) / 1000.0 AS len, SUM(bad) AS bad FROM s GROUP BY day, k`,
	);
	return {
		n: grid(rows.map((r) => ({ day: r.day, k: r.k, v: r.n }))),
		len: grid(rows.map((r) => ({ day: r.day, k: r.k, v: r.len }))),
		bad: grid(rows.map((r) => ({ day: r.day, k: r.k, v: r.bad }))),
	};
}

async function installDaily(c: Ctx): Promise<Grid> {
	if (c.f.grain === "hour") return installHourly(c);
	const dim = isSegment(c.dim) ? DIM_SQL[c.dim] : `'${ALL}'`;
	return grid(
		await q<Row3>(
			c,
			`SELECT first_day AS day, ${dim} AS k, COUNT(*) AS v FROM fi WHERE first_day BETWEEN :from AND :to GROUP BY day, k`,
		),
	);
}

// An install's hour is the hour of its first event on its first day. ponytail: an install with no event left in f on that
// day (a filter by version can do that) is not counted, where the daily count (read from inst) would be.
async function installHourly(c: Ctx): Promise<Grid> {
	const dim = c.dim === "country" ? "COALESCE(i.country, 'unknown')" : isSegment(c.dim) ? `i.${c.dim}` : `'${ALL}'`;
	return grid(
		await q<Row3>(
			c,
			`, first AS (SELECT MIN(e.ts) AS t, ${dim} AS k FROM fi i JOIN f e ON e.install_id = i.install_id AND e.day = i.first_day
         WHERE i.first_day BETWEEN :from AND :to GROUP BY i.install_id)
     SELECT ${bucket(c, "t")} AS day, k, COUNT(*) AS v FROM first GROUP BY 1, 2`,
		),
	);
}

async function rolling(c: Ctx, window: number): Promise<Grid> {
	return grid(
		await q<Row3>(
			c,
			`, act AS (SELECT DISTINCT install_id, day FROM f WHERE day BETWEEN date(:from, :back) AND :to),
       days AS (SELECT DISTINCT day FROM act WHERE day >= :from)
     SELECT d.day AS day, '${ALL}' AS k, COUNT(DISTINCT a.install_id) AS v
     FROM days d JOIN act a ON a.day BETWEEN date(d.day, :back) AND d.day GROUP BY d.day`,
			{ back: `-${window - 1} day` },
		),
	);
}

// For installs first seen in the range: what happened N days after their first day.
// kind "returned" counts installs active on day N; "revenue" sums purchases on day N, in one currency (money: its
// code) or converted into the reporting currency (money: the converter), in which case the cells come with `missing`,
// the currencies left out.
async function cohorts(
	c: Ctx,
	maxN: number,
	kind: "returned" | "revenue" = "returned",
	money?: string | Converter,
): Promise<{
	sizes: { d0: string; k: string; size: number }[];
	cells: { d0: string; k: string; n: number; v: number }[];
	missing?: string[];
}> {
	const dimI = c.dim === "country" ? "COALESCE(i.country, 'unknown')" : isSegment(c.dim) ? `i.${c.dim}` : `'${ALL}'`;
	const sizes = q<{ d0: string; k: string; size: number }>(
		c,
		`SELECT i.first_day AS d0, ${dimI} AS k, COUNT(*) AS size FROM fi i WHERE i.first_day BETWEEN :from AND :to GROUP BY d0, k`,
	);
	// The cells group by position: ev has a column called n (the event's sequence number), which GROUP BY n would mean.
	if (kind === "revenue" && typeof money === "object") {
		// Per currency too, converted here: a cell's day is its cohort's day plus n, so each (currency, day) is a group.
		const pick = picked(c);
		const groups = await q<{ d0: string; k: string; n: number; cur: string; v: number }>(
			c,
			`SELECT i.first_day AS d0, ${dimI} AS k, CAST(julianday(e.day) - julianday(i.first_day) AS INTEGER) AS n, e.currency AS cur, SUM(e.value) AS v
         FROM fi i JOIN ev e ON e.install_id = i.install_id AND e.type = 'business'${pick ? " AND e.currency = :pick" : ""} AND e.day >= i.first_day AND e.day <= date(i.first_day, :reach)
         WHERE i.first_day BETWEEN :from AND :to GROUP BY 1, 2, 3, 4`,
			{ reach: `+${maxN} day`, ...(pick ? { pick } : {}) },
		);
		const cells = new Map<string, { d0: string; k: string; n: number; v: number }>();
		const missing: string[] = [];
		for (const g of groups) {
			const factor = money.factor(String(g.cur), addDays(g.d0, Number(g.n)));
			if (factor === null) {
				missing.push(String(g.cur));
				continue;
			}
			const key = `${g.d0}|${g.k}|${g.n}`;
			const cell = cells.get(key) ?? { d0: g.d0, k: g.k, n: Number(g.n), v: 0 };
			cell.v += Number(g.v) * factor;
			cells.set(key, cell);
		}
		return { sizes: await sizes, cells: [...cells.values()], missing };
	}
	const cells =
		kind === "returned"
			? q<{ d0: string; k: string; n: number; v: number }>(
					c,
					`SELECT i.first_day AS d0, ${dimI} AS k, CAST(julianday(e.day) - julianday(i.first_day) AS INTEGER) AS n, COUNT(DISTINCT i.install_id) AS v
         FROM fi i JOIN ev e ON e.install_id = i.install_id AND e.day > i.first_day AND e.day <= date(i.first_day, :reach)
         WHERE i.first_day BETWEEN :from AND :to GROUP BY 1, 2, 3`,
					{ reach: `+${maxN} day` },
				)
			: q<{ d0: string; k: string; n: number; v: number }>(
					c,
					`SELECT i.first_day AS d0, ${dimI} AS k, CAST(julianday(e.day) - julianday(i.first_day) AS INTEGER) AS n, SUM(e.value) AS v
         FROM fi i JOIN ev e ON e.install_id = i.install_id AND e.type = 'business' AND e.currency = :cur AND e.day >= i.first_day AND e.day <= date(i.first_day, :reach)
         WHERE i.first_day BETWEEN :from AND :to GROUP BY 1, 2, 3`,
					{ reach: `+${maxN} day`, cur: money },
				);
	return { sizes: await sizes, cells: await cells };
}

// Fewer eligible installs than this is too few to call a rate: the figure is left empty.
const MIN_COHORT = 15;

// Folds cohort cells into one line per key: value at each offset over cohorts old enough to have reached it.
function cohortCurve(data: Awaited<ReturnType<typeof cohorts>>, maxN: number, cumulative: boolean, scale: number) {
	const now = today();
	const keys = [...new Set(data.sizes.map((s) => s.k))];
	const size = new Map(data.sizes.map((s) => [`${s.k}|${s.d0}`, Number(s.size)]));
	const cell = new Map(data.cells.map((x) => [`${x.k}|${x.d0}|${x.n}`, Number(x.v)]));
	return keys
		.map((k) => {
			const days = data.sizes.filter((s) => s.k === k).map((s) => s.d0);
			const values: (number | null)[] = [];
			let running = 0;
			for (let n = cumulative ? 0 : 1; n <= maxN; n++) {
				let num = 0,
					den = 0;
				for (const d0 of days) {
					if (addDays(d0, n) > now) continue;
					den += size.get(`${k}|${d0}`)!;
					num += cell.get(`${k}|${d0}|${n}`) ?? 0;
				}
				if (den < MIN_COHORT) {
					values.push(null);
					continue;
				}
				running = cumulative ? running + num / den : num / den;
				values.push(Math.round(running * scale * 100) / 100);
			}
			return { key: k, values, installs: days.reduce((n, d) => n + size.get(`${k}|${d}`)!, 0) };
		})
		.sort((a, b) => b.installs - a.installs)
		.slice(0, 8);
}

// Retention from any start event to any return event, in the shape cohorts() gives, so cohortCurve folds it.
// An install's cohort day is the day of its first start event in the period; it returned on day N if it did the return
// event exactly N days after. Both reads keep to the days that can matter (:rt_lo, :rt_hi: the period's start to its
// end plus the curve's longest day), so neither scans its event type's whole history. Their values are named :rt0,
// :rt1, ... (matcherSql), apart from a segment's :sg names.
async function eventCohorts(c: Ctx, start: Matcher, back: Matcher, maxN: number) {
	const dimI = c.dim === "country" ? "COALESCE(i.country, 'unknown')" : isSegment(c.dim) ? `i.${c.dim}` : `'${ALL}'`;
	const values: Record<string, unknown> = { rt_lo: c.f.from, rt_hi: addDays(c.f.to, maxN) };
	const first = `st AS MATERIALIZED (SELECT install_id, MIN(day) AS d0 FROM ev
         WHERE ${matcherSql(start, "rt", values)} AND day BETWEEN :from AND :to GROUP BY install_id)`;
	const sizes = q<{ d0: string; k: string; size: number }>(
		c,
		`, ${first}
     SELECT st.d0 AS d0, ${dimI} AS k, COUNT(*) AS size FROM st JOIN fi i ON i.install_id = st.install_id GROUP BY d0, k`,
		values,
	);
	const cells = q<{ d0: string; k: string; n: number; v: number }>(
		c,
		`, ${first}
     SELECT st.d0 AS d0, ${dimI} AS k, CAST(julianday(e.day) - julianday(st.d0) AS INTEGER) AS n, COUNT(DISTINCT st.install_id) AS v
     FROM st JOIN fi i ON i.install_id = st.install_id
       JOIN ev e ON e.install_id = st.install_id AND e.day > st.d0 AND e.day <= date(st.d0, :reach)
         AND e.day BETWEEN :rt_lo AND :rt_hi AND ${matcherSql(back, "rt", values, "e")}
     GROUP BY 1, 2, 3`, // by position: ev has a column called n, which a name here would mean
		{ ...values, reach: `+${maxN} day` },
	);
	return { sizes: await sizes, cells: await cells };
}

// --- shaping

const round = (v: number, unit: Unit) => (unit === "count" ? Math.round(v) : Math.round(v * 100) / 100);

function toSeries(
	c: Ctx,
	unit: Unit,
	g: Grid,
	opts: { total: SeriesResult["totalLabel"]; additive?: boolean; overall?: number | null },
): SeriesResult {
	const days = buckets(c.f);
	const grain = c.f.grain ?? "day";
	let series = [...g.entries()].map(([key, m]) => ({
		key,
		values: days.map((d) => (m.has(d) ? round(m.get(d)!, unit) : opts.total === "overall" ? null : 0)) as (
			| number
			| null
		)[],
	}));
	const sum = (s: { values: (number | null)[] }) => s.values.reduce((n: number, v) => n + (v ?? 0), 0);
	// Other (the folded values) is last, as in the legend and the colours, whatever its size.
	series.sort((a, b) => Number(a.key === "Other") - Number(b.key === "Other") || sum(b) - sum(a));
	let note: string | undefined;
	if (series.length > 8) {
		const rest = series.slice(7);
		series = series.slice(0, 7);
		if (opts.additive)
			series.push({ key: "Other", values: days.map((_, i) => rest.reduce((n, s) => n + (s.values[i] ?? 0), 0)) });
		else note = `Showing the 7 largest of ${rest.length + 7} groups.`;
	}
	if (!series.length) series = [{ key: ALL, values: days.map(() => (opts.total === "overall" ? null : 0)) }];
	const flat = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
	const total =
		opts.overall !== undefined
			? opts.overall
			: opts.total === "total"
				? round(
						flat.reduce((n, v) => n + v, 0),
						unit,
					)
				: // An average of whole counts is not a whole count: a quiet game's 0.1 a day must not read as 0.
					series.length === 1
					? Math.round((sum(series[0]) / Math.max(1, days.length)) * (unit === "count" ? 10 : 100)) /
						(unit === "count" ? 10 : 100)
					: null;
	const totalLabel = opts.total === "avg per day" && grain === "hour" ? "avg per hour" : opts.total;
	return { kind: "series", unit, days, grain, series, total, totalLabel, note };
}

// numerator / denominator per key and day; the overall figure is sum(num) / sum(den), not an average of ratios.
function ratio(c: Ctx, unit: Unit, num: Grid, den: Grid, scale = 1): SeriesResult {
	const g: Grid = new Map();
	let N = 0,
		D = 0;
	for (const [k, dm] of den) {
		const out = new Map<string, number>();
		for (const [day, d] of dm) {
			const n = num.get(k)?.get(day) ?? 0;
			if (d) out.set(day, (n / d) * scale);
			N += n;
			D += d;
		}
		g.set(k, out);
	}
	return toSeries(c, unit, g, { total: "overall", overall: D ? round((N / D) * scale, unit) : null });
}

const minus = (a: Grid, b: Grid): Grid => {
	const g: Grid = new Map();
	for (const [k, m] of a) g.set(k, new Map([...m].map(([d, v]) => [d, Math.max(0, v - (b.get(k)?.get(d) ?? 0))])));
	return g;
};

// The share of each day's new installs that played again n days later, and the counts behind the overall share: of
// the installs old enough to have had a day n (`of`), how many played on it (`n`).
async function retained(c: Ctx, n: number): Promise<{ g: Grid; all: { n: number; of: number } }> {
	const data = await cohorts(c, Math.max(n, 7)); // day 1, 3 and 7 share one read
	const now = today();
	const g: Grid = new Map();
	let N = 0,
		D = 0;
	const cell = new Map(data.cells.filter((x) => Number(x.n) === n).map((x) => [`${x.k}|${x.d0}`, Number(x.v)]));
	for (const s of data.sizes) {
		if (addDays(s.d0, n) > now) continue;
		if (!g.has(s.k)) g.set(s.k, new Map());
		const v = cell.get(`${s.k}|${s.d0}`) ?? 0;
		g.get(s.k)!.set(s.d0, (v / Number(s.size)) * 100);
		N += v;
		D += Number(s.size);
	}
	return { g, all: { n: N, of: D } };
}

async function retentionTrend(c: Ctx, n: number): Promise<SeriesResult> {
	const { g, all } = await retained(c, n);
	return toSeries(c, "percent", g, {
		total: "overall",
		overall: all.of >= MIN_COHORT ? round((all.n / all.of) * 100, "percent") : null,
	});
}

async function mainCurrency(c: Ctx): Promise<string> {
	if (c.event && /^[A-Z]{3}$/.test(c.event)) return c.event;
	const [row] = await q<{ currency: string }>(
		c,
		"SELECT currency FROM f WHERE type = 'business' AND day BETWEEN :from AND :to GROUP BY currency ORDER BY SUM(value) DESC LIMIT 1",
	);
	return row?.currency ?? "USD";
}

// Revenue per bucket and group: in the main currency, or with a reporting currency, every currency converted. Converted
// revenue is read per (currency, day) group and each group converted here, so the read is the same seek by day.
// ponytail: with dim "field" the 7 groups kept are ranked by their amounts as they are, across currencies.
const revenue = async (c: Ctx): Promise<{ g: Grid; note?: string }> => {
	const conv = await fxOf(c);
	if (!conv) {
		const cur = await mainCurrency(c);
		const where = "type = 'business' AND currency = :cur";
		const g = groupSql(c, { where, agg: "SUM(value)" });
		return {
			g: grid(
				await q<Row3>(
					c,
					`${g.cte} SELECT ${bucket(c)} AS day, ${g.k} AS k, SUM(value) AS v FROM f WHERE day BETWEEN :from AND :to AND type = 'business' AND currency = :cur GROUP BY 1, 2`,
					{ cur },
				),
			),
		};
	}
	const pick = picked(c);
	const where = `type = 'business'${PICK(c)}`;
	const g = groupSql(c, { where, agg: "SUM(value)" });
	const rows = await q<{ day: string; k: string | null; d: string; cur: string; v: number }>(
		c,
		`${g.cte} SELECT ${bucket(c)} AS day, ${g.k} AS k, day AS d, currency AS cur, SUM(value) AS v FROM f WHERE day BETWEEN :from AND :to AND ${where} GROUP BY 1, 2, 3, 4`,
		pick ? { pick } : {},
	);
	const out: Grid = new Map();
	const missing: string[] = [];
	for (const r of rows) {
		const factor = conv.factor(String(r.cur), String(r.d));
		if (factor === null) {
			missing.push(String(r.cur));
			continue;
		}
		const k = String(r.k ?? ALL);
		const days = out.get(k) ?? new Map<string, number>();
		days.set(String(r.day), (days.get(String(r.day)) ?? 0) + Number(r.v) * factor);
		out.set(k, days);
	}
	return { g: out, note: leftOut(conv, missing) };
};
const ACTIVE = "1",
	PAYING = "type = 'business'";
const dau = (c: Ctx) => evDaily(c, "COUNT(DISTINCT install_id)", ACTIVE);
const payers = (c: Ctx) => evDaily(c, "COUNT(DISTINCT install_id)", PAYING);
// Different installs over the whole period. Daily counts can't be added up to this: one install plays on many days.
const periodInstalls = async (c: Ctx, where: string) =>
	Number(
		(
			await q<{ n: number }>(
				c,
				`SELECT COUNT(DISTINCT install_id) AS n FROM f WHERE day BETWEEN :from AND :to AND (${where})`,
			)
		)[0]?.n ?? 0,
	);
/** Different installs that played in the period: the Overview's "Active installs", and the Segments page's count. */
export const periodActive = (c: Ctx) => periodInstalls(c, ACTIVE);

async function segments(c: Ctx, dim: (typeof SEGMENTS)[number]): Promise<TableResult> {
	const conv = await fxOf(c);
	const cur = conv ? conv.to : await mainCurrency(c);
	const cd = { ...c, dim };
	// Converted, each purchase at its currency's factor for its day: the period is read a day at a time (convertSql).
	const fx = convertSql();
	const money = conv
		? {
				cte: fx.cte,
				from: `${fx.from} WHERE ${fx.on}`,
				amount: `CASE WHEN type = 'business'${PICK(c)} THEN value * ${fx.factor} END`,
				values: fxValues(c, conv),
			}
		: {
				cte: "",
				from: "f WHERE day BETWEEN :from AND :to",
				amount: "CASE WHEN type = 'business' AND currency = :cur THEN value ELSE 0 END",
				values: { cur },
			};
	const [act, fresh, ret, note] = await Promise.all([
		q(
			c,
			`${money.cte} SELECT ${DIM_SQL[dim]} AS segment, COUNT(DISTINCT install_id) AS installs, COUNT(DISTINCT session_id) AS sessions,
            COALESCE(SUM(${money.amount}), 0) AS revenue, SUM(type = 'error') AS errors
          FROM ${money.from} GROUP BY segment ORDER BY installs DESC LIMIT 50`,
			money.values,
		),
		installDaily(cd),
		cohorts(cd, 1),
		conv ? unconverted(c, conv) : undefined,
	]);
	const d1 = new Map(cohortCurve(ret, 1, false, 100).map((s) => [s.key, s.values[0]]));
	const total = act.reduce((n, r) => n + Number(r.installs), 0) || 1;
	return {
		kind: "table",
		columns: [
			{ key: "segment", title: dim[0].toUpperCase() + dim.slice(1), unit: "text" },
			{ key: "installs", title: "Active players", unit: "count" },
			{ key: "share", title: "Share", unit: "percent" },
			{ key: "new_installs", title: "New players", unit: "count" },
			{ key: "sessions", title: "Sessions", unit: "count" },
			{ key: "d1", title: "Day 1 retention", unit: "percent" },
			{ key: "revenue", title: `Revenue (${cur})`, unit: "money" },
			{ key: "errors", title: "Errors", unit: "count" },
		],
		rows: act.map((r) => ({
			...r,
			share: round((Number(r.installs) / total) * 100, "percent"),
			new_installs: [...(fresh.get(String(r.segment))?.values() ?? [])].reduce((n, v) => n + v, 0),
			d1: d1.get(String(r.segment)) ?? null,
			revenue: round(Number(r.revenue), "money"),
		})),
		...(note ? { note } : {}),
	};
}

type FunnelRow = {
	stage: string;
	reached: number;
	completed: number;
	attempts: number;
	fails: number;
	completes: number;
	avg_value: number | null;
	drop: number | null;
	completion: number | null;
	win_rate: number | null;
};

// Installs that started in the period, and how far they got. Stages are ordered by how many of them got there, and
// those the same number reached by who got there first: a later stage can't be reached by more players than the one
// before it, while one old save or tester can see any stage first. Stages off the main path sit among those as popular.
async function funnelRows(c: Ctx): Promise<FunnelRow[]> {
	const rows = await q<
		Record<"reached" | "completed" | "attempts" | "fails" | "completes", number> & {
			stage: string;
			avg_value: number | null;
		}
	>(
		c,
		`SELECT e.name AS stage, COUNT(DISTINCT e.install_id) AS reached,
       COUNT(DISTINCT CASE WHEN e.status = 'complete' THEN e.install_id END) AS completed,
       SUM(e.status = 'start') AS attempts, SUM(e.status = 'fail') AS fails, SUM(e.status = 'complete') AS completes,
       AVG(CASE WHEN e.status = 'complete' THEN e.value END) AS avg_value
     FROM f e JOIN fi i ON i.install_id = e.install_id AND i.first_day BETWEEN :from AND :to
     WHERE e.type = 'progress' AND e.day BETWEEN :from AND :to GROUP BY e.name ORDER BY reached DESC, MIN(e.ts), e.name LIMIT 60`,
	);
	return rows.map((r, i) => ({
		...r,
		drop:
			i < rows.length - 1 && r.reached
				? round(Math.max(0, 1 - rows[i + 1].reached / r.reached) * 100, "percent")
				: null,
		completion: r.reached ? round((r.completed / r.reached) * 100, "percent") : null,
		win_rate: r.completes + r.fails ? round((r.completes / (r.completes + r.fails)) * 100, "percent") : null,
		avg_value: r.avg_value === null ? null : round(r.avg_value, "number"),
	}));
}

// --- custom funnels

/** Median times are worked out only for steps reached by fewer installs than this: sorting more is too slow. */
export const MEDIAN_ROW_LIMIT = 100_000;
// A breakdown shows the 20 largest groups (by installs at the first step), and a note says how many there were.
const FUNNEL_GROUPS = 20;

const ANY_EVENT: Record<Matcher["type"], string> = {
	session_start: "any session start",
	progress: "any stage",
	design: "any custom event",
	business: "any purchase",
	resource: "any currency",
	ad: "any ad",
	error: "any error",
};
const stepLabel = (m: Matcher, i: number) =>
	`${i + 1}. ${m.name ?? ANY_EVENT[m.type]}${m.status ? ` (${m.status})` : ""}`;

// One CTE per step. s0 is each install's first matching event in the period; s1, s2, ... its first matching event
// after the step before, while still within the window from s0 (R3-16: a later repeat of step 1 doesn't restart it).
// Each step reads f, so the filters and a segment narrow a funnel like any metric. k is the breakdown group, read
// from the install's first-step event. The steps' values are named :fn0, :fn1, ... (matcherSql), apart from a
// segment's :sg names.
// Every later step also keeps to the time from the period's start to its end plus the window (:fn_lo, :fn_hi): the
// conditions on s are per install, so without this range each step would read its event type's whole history.
function funnelSteps(c: Ctx, def: FunnelDef) {
	const window = def.window_hours * 3600000;
	const values: Record<string, unknown> = {
		window_ms: window,
		fn_lo: Date.parse(c.f.from),
		fn_hi: Date.parse(c.f.to) + DAY - 1 + window,
	};
	const k = isSegment(c.dim) ? DIM_SQL[c.dim] : `'${ALL}'`;
	const ctes = def.steps.map((m, i) =>
		i === 0
			? // One MIN() with bare columns: SQLite takes k from the row that has the minimum.
				`s0 AS MATERIALIZED (SELECT install_id, t, t AS t0, NULL AS tp, k FROM (SELECT install_id, MIN(ts) AS t, ${k} AS k
           FROM f WHERE ${matcherSql(m, "fn", values)} AND day BETWEEN :from AND :to GROUP BY install_id))`
			: `s${i} AS MATERIALIZED (SELECT s.install_id, MIN(e.ts) AS t, s.t0, s.t AS tp, s.k FROM s${i - 1} s
           JOIN f e ON e.install_id = s.install_id AND e.ts > s.t AND e.ts <= s.t0 + :window_ms
             AND e.ts BETWEEN :fn_lo AND :fn_hi AND ${matcherSql(m, "fn", values, "e")}
           GROUP BY s.install_id)`,
	);
	// Each later step's installs are some of s0's, so one LEFT JOIN per step lines them all up on s0's rows.
	const joins = def.steps
		.slice(1)
		.map((_, j) => ` LEFT JOIN s${j + 1} ON s${j + 1}.install_id = s0.install_id`)
		.join("");
	return { ctes: `, ${ctes.join(",\n  ")}`, joins, values };
}

/** A custom funnel: per step (and per group, with a breakdown) the players who reached it, their share of the first
 *  step's and of the step before's, and the median time from the step before. */
export async function customFunnel(c: Ctx, medianRows = MEDIAN_ROW_LIMIT): Promise<TableResult> {
	const def = c.funnel;
	if (!def) throw new MetricError("A custom funnel needs a funnel: send funnel=<a saved funnel's id>.");
	const { ctes, joins, values } = funnelSteps(c, def);
	const steps = def.steps.map((_, i) => i);
	const counts = await q(
		c,
		`${ctes}
     SELECT s0.k AS k, COUNT(*) OVER () AS n_groups,
       ${steps.map((i) => `COUNT(s${i}.install_id) AS n${i}, SUM(COUNT(s${i}.install_id)) OVER () AS t${i}`).join(", ")}
     FROM s0${joins} GROUP BY s0.k ORDER BY n0 DESC, k LIMIT ${FUNNEL_GROUPS}`,
		values,
	);
	// Each step's installs over every group, not only the groups shown: the window sums run before the LIMIT. The
	// median query sorts every group's installs, so its cap is checked against these.
	const total = (i: number) => Number(counts[0]?.[`t${i}`] ?? 0);
	// The median sorts every install's time, so it runs (as a second query) only for steps it can sort quickly.
	const timed = steps.filter((i) => i > 0 && total(i) > 0 && total(i) < medianRows);
	const medians = timed.length
		? await q<{ i: number; k: string; d: number }>(
				c,
				// The step numbers are our own, so their list is written into the SQL as it is.
				`${ctes},
       d AS (SELECT n.value AS i, s0.k AS k, CASE n.value ${timed.map((i) => `WHEN ${i} THEN s${i}.t - s${i}.tp`).join(" ")} END AS d
             FROM s0${joins} JOIN json_each('${JSON.stringify(timed)}') n),
       r AS (SELECT i, k, d, ROW_NUMBER() OVER (PARTITION BY i, k ORDER BY d) AS rn, COUNT(*) OVER (PARTITION BY i, k) AS n
             FROM d WHERE d IS NOT NULL)
     SELECT i, k, d FROM r WHERE rn = n / 2 + 1`,
				values,
			)
		: [];
	const median = new Map(medians.map((m) => [`${m.i}|${m.k}`, Number(m.d)]));
	// Without a breakdown there is always one row set, zeros included; with one, a row set per group that started.
	const groups = counts.length || c.dim ? counts : [{ k: ALL }];
	const rows = groups.flatMap((g) => {
		const n = steps.map((i) => Number(g[`n${i}`] ?? 0));
		return def.steps.map((m, i) => {
			const ms = median.get(`${i}|${g.k}`);
			return {
				...(c.dim ? { [c.dim]: String(g.k) } : {}),
				step: stepLabel(m, i),
				installs: n[i],
				of_first: n[0] ? round((n[i] / n[0]) * 100, "percent") : null,
				of_previous: i === 0 ? null : n[i - 1] ? round((n[i] / n[i - 1]) * 100, "percent") : null,
				median_seconds: ms === undefined ? null : round(ms / 1000, "seconds"),
			};
		});
	});
	const slow = steps.some((i) => i > 0 && total(i) >= medianRows);
	const all = Number(counts[0]?.n_groups ?? 0);
	const notes = [
		...(slow
			? [
					`Median times are left out for steps reached by ${medianRows.toLocaleString("en-US")} players or more: sorting that many takes too long.`,
				]
			: []),
		...(all > FUNNEL_GROUPS ? [`Showing the ${FUNNEL_GROUPS} largest of ${all} groups.`] : []),
	];
	return {
		kind: "funnel",
		columns: [
			...(c.dim ? [{ key: c.dim, title: DIM_LABEL[c.dim], unit: "text" as const }] : []),
			{ key: "step", title: "Step", unit: "text" },
			{ key: "installs", title: "Players", unit: "count" },
			{ key: "of_first", title: "Converted", unit: "percent" },
			{ key: "of_previous", title: "From previous step", unit: "percent" },
			{ key: "median_seconds", title: "Median time from previous step", unit: "seconds" },
		],
		rows,
		...(notes.length ? { note: notes.join(" ") } : {}),
	};
}

const economyRows = (c: Ctx) =>
	q<{ currency: string; item: string; earned: number; spent: number; installs: number }>(
		c,
		`SELECT name AS currency, COALESCE(item, 'other') AS item,
     SUM(CASE WHEN status = 'source' THEN value ELSE 0 END) AS earned, SUM(CASE WHEN status = 'sink' THEN value ELSE 0 END) AS spent,
     COUNT(DISTINCT install_id) AS installs
   FROM f WHERE type = 'resource' AND day BETWEEN :from AND :to GROUP BY 1, 2 ORDER BY earned + spent DESC LIMIT 80`,
		// GROUP BY position: ev has its own currency column (NULL here), which GROUP BY currency would mean.
	);

// A measurement the SDK takes itself (a web vital), as its 75th percentile per day and over the whole period:
// three in four sessions were at least this good. The period's figure is its own percentile, not an average of the days.
async function p75(c: Ctx, name: string, unit: Unit): Promise<SeriesResult> {
	const at = (
		day: string,
		k: string,
	) => `, v AS (SELECT ${day} AS day, ${k} AS k, value FROM f WHERE type = 'perf' AND name = :perf AND day BETWEEN :from AND :to),
      r AS (SELECT day, k, value, ROW_NUMBER() OVER (PARTITION BY day, k ORDER BY value) AS rn, COUNT(*) OVER (PARTITION BY day, k) AS n FROM v)
    SELECT day, k, value AS v FROM r WHERE rn = (n * 3 + 3) / 4`;
	const [daily, [whole]] = await Promise.all([
		q<Row3>(c, at("day", dimSql(c)), { perf: name }),
		q<Row3>(c, at("''", `'${ALL}'`), { perf: name }),
	]);
	return toSeries(c, unit, grid(daily), { total: "overall", overall: whole ? round(Number(whole.v), unit) : null });
}
// The plain average of a measurement, weighted by how many sessions reported it.
const perfAverage = async (c: Ctx, name: string, unit: Unit) =>
	ratio(
		c,
		unit,
		await evDaily(c, "SUM(value)", `type = 'perf' AND name = '${name}'`),
		await evDaily(c, "COUNT(*)", `type = 'perf' AND name = '${name}'`),
	);

// --- distributions

/** The most values a histogram sorts. Past it the bins and percentiles use the first this many, and say so. */
export const HISTOGRAM_ROW_LIMIT = 200_000;
const BINS = 20;
// A log scale when the 99th percentile is over this many times the 1st (and the 1st is above zero).
const LOG_RATIO = 50;
// Bin edges are shown to 4 significant digits; the counts use the exact edges.
const edge = (v: number) => Number(v.toPrecision(4));

/** The spread of the values `valuesSql` selects (one numeric column named v, read from f and bounded to the period by
 *  the caller): the count, the median and 90th percentile, and 20 bins between the 1st and 99th percentile, with the
 *  values outside counted in the first and last bin. Percentiles are nearest-rank, read with ORDER BY v LIMIT 1 OFFSET k.
 *  `cte`: CTEs valuesSql reads (", name AS (...)"), like convertSql's. */
export async function histogram(
	c: Ctx,
	unit: Unit,
	valuesSql: string,
	more: Record<string, unknown> = {},
	rows = HISTOGRAM_ROW_LIMIT,
	cte = "",
): Promise<HistogramResult> {
	// s is what the bins and percentiles read: at most `rows` of the values. k counts them (n) and all of them (total).
	const base = `${cte}, vals AS MATERIALIZED (${valuesSql}), s AS MATERIALIZED (SELECT v FROM vals LIMIT :hist_rows),
     k AS (SELECT (SELECT COUNT(*) FROM vals) AS total, COUNT(*) AS n FROM s)`;
	const at = (percent: number) =>
		`(SELECT v FROM s ORDER BY v LIMIT 1 OFFSET (SELECT (n * ${percent} + 99) / 100 - 1 FROM k))`;
	const [stats] = await q<Record<"total" | "n" | "p1" | "p99" | "median" | "p90", number | null>>(
		c,
		`${base} SELECT total, n, ${at(1)} AS p1, ${at(99)} AS p99, ${at(50)} AS median, ${at(90)} AS p90 FROM k`,
		{ ...more, hist_rows: rows },
	);
	const total = Number(stats?.total ?? 0);
	if (!total || stats?.p1 == null || stats.p99 == null)
		return { kind: "histogram", unit, bins: [], median: null, p90: null, n: 0, scale: "linear" };
	const lo = Number(stats.p1),
		hi = Number(stats.p99),
		used = Number(stats.n);
	const head = {
		kind: "histogram" as const,
		unit,
		median: round(Number(stats.median), unit),
		p90: round(Number(stats.p90), unit),
		n: total,
		...(used < total
			? {
					note: `Bars and percentiles use the first ${used.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} values.`,
				}
			: {}),
	};
	// Counts are whole numbers, so their bars are whole numbers wide ([1,2) holds the 1s): one per number up to 20 of
	// them, else the narrowest whole width that fits in 20. Other units: equal widths, or equal ratios on a log scale.
	const whole = unit === "count";
	if (!whole && hi <= lo) return { ...head, bins: [{ from: edge(lo), to: edge(hi), n: used }], scale: "linear" };
	const log = !whole && lo > 0 && hi / lo > LOG_RATIO;
	const width = whole ? Math.max(1, Math.ceil((Math.floor(hi) - Math.ceil(lo) + 1) / BINS)) : 0;
	const bars = whole ? Math.ceil((Math.floor(hi) - Math.ceil(lo) + 1) / width) : BINS;
	const edges = Array.from({ length: bars + 1 }, (_, i) =>
		whole ? Math.ceil(lo) + i * width : log ? lo * (hi / lo) ** (i / BINS) : lo + ((hi - lo) * i) / BINS,
	);
	if (!whole) {
		edges[0] = lo;
		edges[BINS] = hi;
	}
	// A value's bin is found by walking the inner edges, so SQLite needs no ln or floor. The edges are numbers of ours,
	// bound by name like every other value. GROUP BY 1: the position, as ev has columns of many names.
	const inner = edges.slice(1, bars);
	const shown = (v: number) => (whole ? v : edge(v));
	if (!inner.length)
		return { ...head, bins: [{ from: shown(edges[0]), to: shown(edges[1]), n: used }], scale: "linear" };
	const counts = await q<{ bin: number; n: number }>(
		c,
		`${base} SELECT CASE ${inner.map((_, i) => `WHEN v < :hist_e${i} THEN ${i}`).join(" ")} ELSE ${bars - 1} END AS bin, COUNT(*) AS n
     FROM s GROUP BY 1`,
		{ ...more, hist_rows: rows, ...Object.fromEntries(inner.map((e, i) => [`hist_e${i}`, e])) },
	);
	const n = Array<number>(bars).fill(0);
	for (const r of counts) n[Number(r.bin)] = Number(r.n);
	return {
		...head,
		bins: n.map((count, i) => ({ from: shown(edges[i]), to: shown(edges[i + 1]), n: count })),
		scale: log ? "log" : "linear",
	};
}

const IN_PERIOD = "day BETWEEN :from AND :to";
// A session's length in seconds, from its first event to its last.
const SESSION_SECONDS = "(MAX(ts) - MIN(ts)) / 1000.0";

const sessionLengths = (c: Ctx) =>
	histogram(c, "seconds", `SELECT ${SESSION_SECONDS} AS v FROM f WHERE ${IN_PERIOD} GROUP BY session_id`);
const sessionsPerInstall = (c: Ctx) =>
	histogram(c, "count", `SELECT COUNT(DISTINCT session_id) AS v FROM f WHERE ${IN_PERIOD} GROUP BY install_id`);
const playtimePerInstall = (c: Ctx) =>
	histogram(
		c,
		"seconds",
		`SELECT SUM(len) AS v FROM (SELECT install_id, ${SESSION_SECONDS} AS len FROM f WHERE ${IN_PERIOD} GROUP BY session_id) GROUP BY install_id`,
	);
// One currency's amounts, the main one as revenue picks it: never several currencies added together. With a reporting
// currency, every purchase converted at its day's rate before an install's are added up.
const spendPerPayer = async (c: Ctx) => {
	const conv = await fxOf(c);
	if (!conv)
		return histogram(
			c,
			"money",
			`SELECT SUM(value) AS v FROM f WHERE type = 'business' AND currency = :cur AND ${IN_PERIOD} GROUP BY install_id`,
			{ cur: await mainCurrency(c) },
		);
	const fx = convertSql();
	const [spread, note] = await Promise.all([
		histogram(
			c,
			"money",
			`SELECT SUM(value * ${fx.factor}) AS v FROM ${fx.from} WHERE ${fx.on} AND type = 'business'${PICK(c)}
			GROUP BY install_id HAVING COUNT(${fx.factor}) > 0`,
			fxValues(c, conv),
			HISTOGRAM_ROW_LIMIT,
			fx.cte,
		),
		unconverted(c, conv),
	]);
	return withNote(spread, note);
};
// One count for each install and stage (progress start events), narrowed to a stage or a prefix with event.
const attemptsPerStage = (c: Ctx) => {
	const nf = nameFilter(c);
	return histogram(
		c,
		"count",
		`SELECT COUNT(*) AS v FROM f WHERE type = 'progress' AND status = 'start' AND ${IN_PERIOD}${nf.sql} GROUP BY install_id, name`,
		nf.values,
	);
};
const eventValues = (c: Ctx) => {
	const nf = nameFilter(c);
	return histogram(
		c,
		"number",
		`SELECT value AS v FROM f WHERE type = 'design' AND value IS NOT NULL AND ${IN_PERIOD}${nf.sql}`,
		nf.values,
	);
};
// The field's name is checked in runMetric, and its json path is a bound value ($."key", quoted so a dotted name is one
// key). Only numbers count: json_type says whether a field is a number, a text or absent.
const fieldValues = (c: Ctx) => {
	const nf = nameFilter(c);
	return histogram(
		c,
		"number",
		`SELECT json_extract(fields, :hist_path) AS v FROM f WHERE fields IS NOT NULL AND json_type(fields, :hist_path) IN ('integer', 'real') AND ${IN_PERIOD}${nf.sql}`,
		{ ...nf.values, hist_path: `$."${c.field}"` },
	);
};

// --- feature matrix

/** The most events a feature matrix plots: the most reached. */
export const SCATTER_LIMIT = 50;

/** For each custom event: its reach (the share of the period's active installs that did it) and its frequency (times
 *  it happened per active day of those installs: all their active days, so a feature used in a burst reads lower than
 *  one used daily). The name is only ever a value read back and shown, never part of SQL; event narrows by prefix with
 *  substr (nameFilter). GROUP BY 1: the position, as ev has columns of many names. */
export async function featureMatrix(c: Ctx, limit = SCATTER_LIMIT): Promise<ScatterResult> {
	const nf = nameFilter(c);
	const rows = await q<{ name: string; reached: number; times: number; days: number; active: number }>(
		c,
		`, act AS MATERIALIZED (SELECT install_id, COUNT(DISTINCT day) AS days FROM f WHERE ${IN_PERIOD} GROUP BY install_id),
     d AS (SELECT name, install_id, COUNT(*) AS c FROM f WHERE type = 'design' AND name IS NOT NULL AND ${IN_PERIOD}${nf.sql} GROUP BY 1, 2)
     SELECT d.name AS name, COUNT(*) AS reached, SUM(d.c) AS times, SUM(act.days) AS days, (SELECT COUNT(*) FROM act) AS active
     FROM d JOIN act ON act.install_id = d.install_id GROUP BY 1 ORDER BY reached DESC, times DESC, name LIMIT :scatter_rows`,
		{ ...nf.values, scatter_rows: limit + 1 },
	);
	return {
		kind: "scatter",
		points: rows.slice(0, limit).map((r) => ({
			key: String(r.name),
			x: round((Number(r.reached) / Math.max(1, Number(r.active))) * 100, "percent"),
			y: round(Number(r.times) / Math.max(1, Number(r.days)), "number"),
			n: Number(r.reached),
		})),
		x: { label: "Reach", unit: "percent" },
		y: { label: "Frequency", unit: "number" },
		...(rows.length > limit ? { note: `Showing the ${limit} most reached events; there are more.` } : {}),
	};
}

// --- the metrics

const RUN: Record<string, (c: Ctx) => Promise<Result>> = {
	dau: async (c) => toSeries(c, "count", await dau(c), { total: "avg per day" }),
	new_installs: async (c) => toSeries(c, "count", await installDaily(c), { total: "total", additive: true }),
	returning_installs: async (c) =>
		toSeries(c, "count", minus(await dau(c), await installDaily(c)), { total: "avg per day" }),
	wau: async (c) => toSeries(c, "count", await rolling(c, 7), { total: "avg per day" }),
	mau: async (c) => toSeries(c, "count", await rolling(c, 30), { total: "avg per day" }),
	stickiness: async (c) =>
		ratio({ ...c, dim: null }, "percent", await dau({ ...c, dim: null }), await rolling(c, 30), 100),
	sessions: async (c) => toSeries(c, "count", (await sessionDaily(c)).n, { total: "total", additive: true }),
	sessions_per_install: async (c) => ratio(c, "number", (await sessionDaily(c)).n, await dau(c)),
	session_length: async (c) => {
		const s = await sessionDaily(c);
		return ratio(c, "seconds", s.len, s.n);
	},
	playtime_per_install: async (c) => ratio(c, "seconds", (await sessionDaily(c)).len, await dau(c)),
	events_total: async (c) =>
		toSeries(c, "count", await evDaily(c, "COUNT(*)", "1"), { total: "total", additive: true }),

	retention_cohorts: async (c) => {
		const offsets = [1, 2, 3, 4, 5, 6, 7, 14, 30];
		const data = await cohorts({ ...c, dim: null }, 30);
		const now = today();
		const cell = new Map(data.cells.map((x) => [`${x.d0}|${x.n}`, Number(x.v)]));
		const rows = [...data.sizes]
			.sort((a, b) => (a.d0 < b.d0 ? 1 : -1))
			.map((s) => ({
				day: s.d0,
				size: Number(s.size),
				values: offsets.map((n) =>
					addDays(s.d0, n) > now ? null : round(((cell.get(`${s.d0}|${n}`) ?? 0) / Number(s.size)) * 100, "percent"),
				),
			}));
		const average = offsets.map((_, i) => {
			const ok = rows.filter((r) => r.values[i] !== null);
			const den = ok.reduce((n, r) => n + r.size, 0);
			return den ? round(ok.reduce((n, r) => n + r.values[i]! * r.size, 0) / den, "percent") : null;
		});
		return { kind: "cohort", offsets, cohorts: rows, average };
	},
	retention_curve: async (c) => {
		const curve = cohortCurve(await cohorts(c, 30), 30, false, 100);
		return {
			kind: "curve",
			unit: "percent",
			x: Array.from({ length: 31 }, (_, i) => i),
			series: curve.map((s) => ({ key: s.key, values: [s.installs ? 100 : null, ...s.values] })),
		};
	},
	event_retention: async (c) => {
		const { start, back } = c.retention!; // runMetric refuses a request without both
		const curve = cohortCurve(await eventCohorts(c, start, back, 30), 30, false, 100);
		return {
			kind: "curve",
			unit: "percent",
			x: Array.from({ length: 31 }, (_, i) => i),
			series: curve.map((s) => ({ key: s.key, values: [s.installs ? 100 : null, ...s.values] })),
		};
	},
	d1: (c) => retentionTrend(c, 1),
	d3: (c) => retentionTrend(c, 3),
	d7: (c) => retentionTrend(c, 7),
	d30: (c) => retentionTrend(c, 30),

	funnel: async (c) => ({
		kind: "funnel",
		columns: [
			{ key: "stage", title: "Stage", unit: "text" },
			{ key: "reached", title: "Players reached", unit: "count" },
			{ key: "completed", title: "Players completed", unit: "count" },
			{ key: "completion", title: "Completion", unit: "percent" },
			{ key: "drop", title: "Lost before next stage", unit: "percent" },
			{ key: "attempts", title: "Attempts", unit: "count" },
			{ key: "fails", title: "Fails", unit: "count" },
			{ key: "win_rate", title: "Win rate", unit: "percent" },
			{ key: "avg_value", title: "Avg score", unit: "number" },
		],
		rows: await funnelRows(c),
	}),
	custom_funnel: (c) => customFunnel(c),
	stage_starts: async (c) =>
		toSeries(c, "count", await evDaily(c, "COUNT(*)", "type = 'progress' AND status = 'start'"), {
			total: "total",
			additive: true,
		}),
	stage_completes: async (c) =>
		toSeries(c, "count", await evDaily(c, "COUNT(*)", "type = 'progress' AND status = 'complete'"), {
			total: "total",
			additive: true,
		}),
	stage_fails: async (c) =>
		toSeries(c, "count", await evDaily(c, "COUNT(*)", "type = 'progress' AND status = 'fail'"), {
			total: "total",
			additive: true,
		}),
	win_rate: async (c) =>
		ratio(
			c,
			"percent",
			await evDaily(c, "COUNT(*)", "type = 'progress' AND status = 'complete'", false, {
				where: "type = 'progress' AND status IN ('complete', 'fail')",
				agg: "COUNT(*)",
			}),
			await evDaily(c, "COUNT(*)", "type = 'progress' AND status IN ('complete', 'fail')"),
			100,
		),

	revenue: async (c) => {
		const r = await revenue(c);
		return withNote(toSeries(c, "money", r.g, { total: "total", additive: true }), r.note);
	},
	transactions: async (c) =>
		toSeries(c, "count", await evDaily(c, "COUNT(*)", "type = 'business'"), { total: "total", additive: true }),
	paying_installs: async (c) => toSeries(c, "count", await payers(c), { total: "avg per day" }),
	conversion: async (c) => ratio(c, "percent", await payers(c), await dau(c), 100),
	arpdau: async (c) => {
		const r = await revenue(c);
		return withNote(ratio(c, "money", r.g, await dau(c)), r.note);
	},
	arppu: async (c) => {
		const r = await revenue(c);
		return withNote(ratio(c, "money", r.g, await payers(c)), r.note);
	},
	ltv_curve: async (c) => {
		// Converted, the rates reach as far as the cohorts' last day can: 30 days on, up to today.
		const last = addDays(c.f.to, 30);
		// biome-ignore lint/complexity/useMathMinMax: days are "2026-12-03" strings; Math.min would turn them into NaN
		const conv = await fxOf(c, c.f.from, last < today() ? last : today());
		const data = await cohorts(c, 30, "revenue", conv ?? (await mainCurrency(c)));
		const curve = cohortCurve(data, 30, true, 1);
		const result: CurveResult = {
			kind: "curve",
			unit: "money",
			x: Array.from({ length: 31 }, (_, i) => i),
			series: curve.map((s) => ({ key: s.key, values: s.values })),
		};
		return conv ? withNote(result, leftOut(conv, data.missing ?? [])) : result;
	},
	top_items: async (c) => {
		const conv = await fxOf(c);
		const cur = conv ? conv.to : await mainCurrency(c);
		// Converted, each purchase at its currency's factor for its day, a day at a time (convertSql): an item's buyers
		// can't be added up from groups per currency and day. A purchase that doesn't convert isn't counted.
		const fx = convertSql();
		const [rows, note] = await Promise.all([
			conv
				? q(
						c,
						`${fx.cte} SELECT name AS item, COUNT(${fx.factor}) AS purchases,
         COUNT(DISTINCT CASE WHEN ${fx.factor} IS NOT NULL THEN install_id END) AS installs,
         SUM(value * ${fx.factor}) AS revenue, SUM(value * ${fx.factor}) / COUNT(${fx.factor}) AS avg_price
       FROM ${fx.from} WHERE ${fx.on} AND type = 'business'${PICK(c)}
       GROUP BY name HAVING COUNT(${fx.factor}) > 0 ORDER BY revenue DESC LIMIT 30`,
						fxValues(c, conv),
					)
				: q(
						c,
						`SELECT name AS item, COUNT(*) AS purchases, COUNT(DISTINCT install_id) AS installs, SUM(value) AS revenue, AVG(value) AS avg_price
       FROM f WHERE type = 'business' AND currency = :cur AND day BETWEEN :from AND :to GROUP BY name ORDER BY revenue DESC LIMIT 30`,
						{ cur },
					),
			conv ? unconverted(c, conv) : undefined,
		]);
		return {
			kind: "table",
			columns: [
				{ key: "item", title: "Item", unit: "text" },
				{ key: "revenue", title: `Revenue (${cur})`, unit: "money" },
				{ key: "purchases", title: "Purchases", unit: "count" },
				{ key: "installs", title: "Buyers", unit: "count" },
				{ key: "avg_price", title: "Avg price", unit: "money" },
			],
			rows: rows.map((r) => ({
				...r,
				revenue: round(Number(r.revenue), "money"),
				avg_price: round(Number(r.avg_price), "money"),
			})),
			...(note ? { note } : {}),
		};
	},
	ad_impressions: async (c) =>
		toSeries(
			c,
			"count",
			await evDaily(c, "COUNT(*)", c.dim === "status" ? "type = 'ad'" : "type = 'ad' AND status = 'show'"),
			{ total: "total", additive: true },
		),
	ad_revenue: async (c) =>
		toSeries(c, "money", await evDaily(c, "SUM(value)", "type = 'ad' AND value IS NOT NULL"), {
			total: "total",
			additive: true,
		}),

	lcp: (c) => p75(c, "lcp", "ms"),
	inp: (c) => p75(c, "inp", "ms"),
	cls: (c) => p75(c, "cls", "number"),
	fcp: (c) => p75(c, "fcp", "ms"),
	ttfb: (c) => p75(c, "ttfb", "ms"),
	load_time: (c) => p75(c, "load", "ms"),
	boot_time: (c) => p75(c, PERF_BOOT, "ms"),
	memory: (c) => p75(c, PERF_MEMORY, "mb"),
	fps: (c) => perfAverage(c, "fps", "number"),
	slow_frames: (c) => perfAverage(c, "slow_frames", "percent"),

	resource_earned: async (c) =>
		toSeries(c, "number", await evDaily(c, "SUM(value)", "type = 'resource' AND status = 'source'", true), {
			total: "total",
			additive: true,
		}),
	resource_spent: async (c) =>
		toSeries(c, "number", await evDaily(c, "SUM(value)", "type = 'resource' AND status = 'sink'", true), {
			total: "total",
			additive: true,
		}),
	economy: async (c) => ({
		kind: "table",
		columns: [
			{ key: "currency", title: "Currency", unit: "text" },
			{ key: "item", title: "Source or sink", unit: "text" },
			{ key: "earned", title: "Earned", unit: "number" },
			{ key: "spent", title: "Spent", unit: "number" },
			{ key: "installs", title: "Players", unit: "count" },
		],
		rows: await economyRows(c),
	}),

	event_count: async (c) =>
		toSeries(c, "count", await evDaily(c, "COUNT(*)", "type = 'design'", true), { total: "total", additive: true }),
	event_installs: async (c) =>
		toSeries(c, "count", await evDaily(c, "COUNT(DISTINCT install_id)", "type = 'design'", true), {
			total: "avg per day",
		}),
	session_length_dist: sessionLengths,
	sessions_per_install_dist: sessionsPerInstall,
	playtime_per_install_dist: playtimePerInstall,
	spend_per_payer_dist: spendPerPayer,
	attempts_per_stage_dist: attemptsPerStage,
	event_value_dist: eventValues,
	field_value_dist: fieldValues,
	feature_matrix: (c) => featureMatrix(c),
	event_value: async (c) =>
		toSeries(c, "number", await evDaily(c, "SUM(value)", "type = 'design' AND value IS NOT NULL", true), {
			total: "total",
			additive: true,
		}),
	event_average: async (c) =>
		ratio(
			c,
			"number",
			await evDaily(c, "SUM(value)", "type = 'design' AND value IS NOT NULL", true, {
				where: "type = 'design' AND value IS NOT NULL",
				agg: "COUNT(*)",
			}),
			await evDaily(c, "COUNT(*)", "type = 'design' AND value IS NOT NULL", true),
		),
	top_events: async (c) => ({
		kind: "table",
		columns: [
			{ key: "name", title: "Event", unit: "text" },
			{ key: "count", title: "Count", unit: "count" },
			{ key: "installs", title: "Players", unit: "count" },
			{ key: "per_install", title: "Per player", unit: "number" },
			{ key: "total_value", title: "Value (sum)", unit: "number" },
			{ key: "avg_value", title: "Value (avg)", unit: "number" },
		],
		rows: (
			await q(
				c,
				`SELECT name, COUNT(*) AS count, COUNT(DISTINCT install_id) AS installs, SUM(value) AS total_value, AVG(value) AS avg_value
       FROM f WHERE type = 'design' AND day BETWEEN :from AND :to GROUP BY name ORDER BY count DESC LIMIT 50`,
			)
		).map((r) => ({
			...r,
			per_install: round(Number(r.count) / Math.max(1, Number(r.installs)), "number"),
			avg_value: r.avg_value === null ? null : round(Number(r.avg_value), "number"),
		})),
	}),

	error_free_sessions: async (c) => {
		const s = await sessionDaily(c);
		return ratio(c, "percent", minus(s.n, s.bad), s.n, 100);
	},
	errors: async (c) =>
		toSeries(c, "count", await evDaily(c, "COUNT(*)", "type = 'error'"), { total: "total", additive: true }),
	error_installs: async (c) =>
		toSeries(c, "count", await evDaily(c, "COUNT(DISTINCT install_id)", "type = 'error'"), { total: "avg per day" }),
	top_errors: async (c) => ({
		kind: "table",
		columns: [
			{ key: "message", title: "Message", unit: "text" },
			{ key: "severity", title: "Severity", unit: "text" },
			{ key: "count", title: "Count", unit: "count" },
			{ key: "installs", title: "Players", unit: "count" },
			{ key: "versions", title: "Versions", unit: "text" },
			{ key: "platforms", title: "Platforms", unit: "text" },
			{ key: "first_seen", title: "First seen", unit: "text" },
			{ key: "last_seen", title: "Last seen", unit: "text" },
		],
		rows: await q(
			c,
			`SELECT name AS message, MAX(status) AS severity, COUNT(*) AS count, COUNT(DISTINCT install_id) AS installs,
         REPLACE(GROUP_CONCAT(DISTINCT version), ',', ', ') AS versions, REPLACE(GROUP_CONCAT(DISTINCT platform), ',', ', ') AS platforms,
         MIN(day) AS first_seen, MAX(day) AS last_seen
       FROM f WHERE type = 'error' AND day BETWEEN :from AND :to AND (:text IS NULL OR instr(lower(name), lower(:text)) > 0)
       GROUP BY name ORDER BY count DESC LIMIT 40`,
			{ text: c.event ?? null },
		),
	}),

	platforms: (c) => segments(c, "platform"),
	versions: (c) => segments(c, "version"),
	countries: (c) => segments(c, "country"),
};

// --- error groups
// An error group is the events of type error that share a fingerprint. Events from before fingerprints (fp is null) group
// by their message instead, under the id "n_" and the message's hash (legacyErrorId), which a route can carry safely.
// Every read is bounded by the period, and a group's own by its index (events_by_fp).

/** The most groups one list holds, the most versions kept for one group, and the most stacks a detail shows. */
export const MAX_ERROR_GROUPS = 100;
const MAX_ERROR_VERSIONS = 20;
const MAX_ERROR_STACKS = 5;
const SPARK_DAYS = 14;
// The most distinct fingerprint-less messages looked through to find the one an "n_" id stands for.
const LEGACY_NAMES = 2000;
// A group's key: its fingerprint, or "n:" and its message. No fingerprint starts with "n:".
const ERROR_KEY = "CASE WHEN fp IS NULL THEN 'n:' || COALESCE(name, '') ELSE fp END";
const SEVERITY = ["critical", "error", "warning"] as const;

export type { ErrorGroup, ErrorGroupDetail } from "./error-types.ts";

type Only = { sql: string; values: Record<string, unknown> };
/**
 * Which groups a list holds: the `top` most frequent ones that are not in `exclude`, and every one in `include` (the
 * groups someone gave a status, so a quiet one is not lost behind a hundred busy ones). Keys are fingerprints.
 */
export type ErrorPick = { include: string[]; exclude: string[]; top: number };
const BUSIEST: ErrorPick = { include: [], exclude: [], top: MAX_ERROR_GROUPS };

// The period as milliseconds, for the (project_id, fp, ts) and (project_id, type, ts) indexes to range over; the day
// test stays beside it, as the period is whole days.
const tsRange = (f: Filters) => ({ from_ms: Date.parse(f.from), to_ms: Date.parse(f.to) + DAY });
const IN_TIME = "ts >= :from_ms AND ts < :to_ms";

async function errorRows(c: Ctx, only: Only | null, keys: ErrorPick = BUSIEST): Promise<ErrorGroup[]> {
	const sparkFrom = addDays(c.f.to, -(SPARK_DAYS - 1));
	// c.event is a text to find in the message (search_errors); it narrows the events, so the counts are of matching ones.
	const base = `, eg AS (SELECT ${ERROR_KEY} AS k, name, status, version, platform, install_id, session_id, ts, day FROM f
      WHERE type = 'error' AND day BETWEEN :from AND :to AND ${IN_TIME} AND (:text IS NULL OR instr(lower(name), lower(:text)) > 0)${only?.sql ?? ""}),
    pick AS (SELECT k FROM (SELECT k FROM eg WHERE k NOT IN (SELECT value FROM json_each(:exclude))
        GROUP BY 1 ORDER BY COUNT(*) DESC, 1 LIMIT ${keys.top})
      UNION SELECT k FROM eg WHERE k IN (SELECT value FROM json_each(:include)))`;
	const values = {
		text: c.event ?? null,
		spark_from: sparkFrom,
		include: JSON.stringify(keys.include),
		exclude: JSON.stringify(keys.exclude),
		...tsRange(c.f),
		...only?.values,
	};
	const [heads, versions, sparks, messages] = await Promise.all([
		q<{
			k: string;
			hits: number;
			installs: number;
			sessions: number;
			first_ts: number;
			last_ts: number;
			sev: number;
			platforms: string | null;
		}>(
			c,
			`${base} SELECT k, COUNT(*) AS hits, COUNT(DISTINCT install_id) AS installs, COUNT(DISTINCT session_id) AS sessions,
          MIN(ts) AS first_ts, MAX(ts) AS last_ts,
          MIN(CASE status WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END) AS sev,
          GROUP_CONCAT(DISTINCT platform) AS platforms
        FROM eg WHERE k IN (SELECT k FROM pick) GROUP BY 1 ORDER BY hits DESC, 1`,
			values,
		),
		// first_version is the group's earliest version of all, worked out before only the 20 seen last are kept.
		q<{ k: string; version: string; hits: number; first_ts: number; last_ts: number; first_version: string }>(
			c,
			`${base} SELECT k, version, hits, first_ts, last_ts, first_version FROM (
          SELECT k, version, COUNT(*) AS hits, MIN(ts) AS first_ts, MAX(ts) AS last_ts,
            ROW_NUMBER() OVER (PARTITION BY k ORDER BY MAX(ts) DESC, version) AS r,
            FIRST_VALUE(version) OVER (PARTITION BY k ORDER BY MIN(ts), version) AS first_version
          FROM eg WHERE k IN (SELECT k FROM pick) GROUP BY 1, 2) WHERE r <= ${MAX_ERROR_VERSIONS} ORDER BY k, r`,
			values,
		),
		q<{ k: string; day: string; hits: number }>(
			c,
			`${base} SELECT k, day, COUNT(*) AS hits FROM eg WHERE k IN (SELECT k FROM pick) AND day >= :spark_from GROUP BY 1, 2`,
			values,
		),
		q<{ k: string; name: string }>(
			c,
			`${base} SELECT k, name FROM (SELECT k, name, ROW_NUMBER() OVER (PARTITION BY k ORDER BY ts DESC) AS r
          FROM eg WHERE k IN (SELECT k FROM pick)) WHERE r = 1`,
			values,
		),
	]);
	// Keys are game text: Maps, never a plain object.
	const byKey = <T extends { k: string }>(rows: T[]) => {
		const m = new Map<string, T[]>();
		for (const r of rows) m.set(r.k, [...(m.get(r.k) ?? []), r]);
		return m;
	};
	const vers = byKey(versions);
	const days = byKey(sparks);
	const named = new Map(messages.map((m) => [m.k, m.name]));
	const sparkDays = dayList(sparkFrom, c.f.to);
	return Promise.all(
		heads.map(async (h) => {
			const vs = (vers.get(h.k) ?? []).map(
				(v): ErrorVersion => ({
					version: v.version,
					events: Number(v.hits),
					first_ts: Number(v.first_ts),
					last_ts: Number(v.last_ts),
				}),
			);
			const perDay = new Map((days.get(h.k) ?? []).map((d) => [d.day, Number(d.hits)]));
			const message = named.get(h.k) ?? "";
			return {
				id: h.k.startsWith("n:") ? await legacyErrorId(h.k.slice(2)) : h.k,
				message: h.k.startsWith("n:") ? h.k.slice(2) : message,
				severity: SEVERITY[Number(h.sev)] ?? null,
				events: Number(h.hits),
				installs: Number(h.installs),
				sessions: Number(h.sessions),
				first_ts: Number(h.first_ts),
				last_ts: Number(h.last_ts),
				first_version: vers.get(h.k)?.[0]?.first_version ?? null,
				last_version: vs[0]?.version ?? null,
				platforms: (h.platforms ?? "").split(",").filter(Boolean).sort(),
				versions: vs,
				spark: sparkDays.map((d) => perDay.get(d) ?? 0),
			};
		}),
	);
}

/** The period's error groups: by default the most frequent (at most MAX_ERROR_GROUPS); `keys` says which others. c.event narrows to messages containing it. */
export const errorGroups = (c: Ctx, keys?: ErrorPick): Promise<ErrorGroup[]> => errorRows(c, null, keys);

// What selects one group's events: its fingerprint, or for the legacy "n_" id its message, found among the period's
// fingerprint-less messages (the most frequent LEGACY_NAMES of them, so every listed group is found).
async function groupOnly(c: Ctx, id: string): Promise<Only | null> {
	if (!ERROR_ID.test(id)) return null;
	if (!id.startsWith("n_")) return { sql: " AND fp = :only", values: { only: id } };
	const names = await q<{ name: string }>(
		c,
		`SELECT COALESCE(name, '') AS name FROM f WHERE type = 'error' AND fp IS NULL AND day BETWEEN :from AND :to AND ${IN_TIME}
      GROUP BY 1 ORDER BY COUNT(*) DESC, 1 LIMIT ${LEGACY_NAMES}`,
		tsRange(c.f),
	);
	for (const { name } of names) {
		if ((await legacyErrorId(name)) === id)
			return { sql: " AND fp IS NULL AND COALESCE(name, '') = :only", values: { only: name } };
	}
	return null;
}

/** One group of the period with its last stacks, or null when the id is not an error group id or has no events in it. */
export async function errorGroup(c: Ctx, id: string): Promise<ErrorGroupDetail | null> {
	const only = await groupOnly(c, id);
	if (!only) return null;
	const [group] = await errorRows({ ...c, event: null }, only);
	if (!group) return null;
	const stacks = await q<ErrorStack>(
		c,
		`SELECT ts, version, platform, name AS message, detail, fields FROM f
      WHERE type = 'error' AND day BETWEEN :from AND :to AND ${IN_TIME}${only.sql} AND (detail IS NOT NULL OR fields IS NOT NULL)
      ORDER BY ts DESC LIMIT ${MAX_ERROR_STACKS}`,
		{ ...only.values, ...tsRange(c.f) },
	);
	return { ...group, stacks: stacks.map((s) => ({ ...s, ts: Number(s.ts) })) };
}

// A group's versions are text from games: a game that sends a new one every event would otherwise fill this.
const MAX_VERSIONS_SEEN = 1000;

/** Every distinct version one group was seen in during the period (not the display list's few), or null if no such group. */
export async function errorVersionsSeen(c: Ctx, id: string): Promise<string[] | null> {
	const only = await groupOnly(c, id);
	if (!only) return null;
	const rows = await q<{ version: string }>(
		c,
		`SELECT version FROM f WHERE type = 'error' AND day BETWEEN :from AND :to AND ${IN_TIME}${only.sql}
      GROUP BY 1 ORDER BY 1 LIMIT ${MAX_VERSIONS_SEEN}`,
		{ ...only.values, ...tsRange(c.f) },
	);
	return rows.length ? rows.map((r) => r.version) : null;
}

/**
 * The versions the given fingerprints were seen in after `since` (ms) within the period, with the last time each was.
 * No platform, version, text or segment filter applies: a filter must not hide a group that came back.
 */
export async function errorSeenSince(
	c: Ctx,
	ids: string[],
	since: number,
): Promise<{ fp: string; version: string; last_ts: number }[]> {
	if (!ids.length) return [];
	const range = tsRange(c.f);
	const wide: Ctx = { db: c.db, id: c.id, f: { from: c.f.from, to: c.f.to }, memo: c.memo };
	const rows = await q<{ fp: string; version: string; last_ts: number }>(
		wide,
		`SELECT fp, version, MAX(ts) AS last_ts FROM f
      WHERE type = 'error' AND day BETWEEN :from AND :to AND ts >= :seen_from AND ts < :to_ms
        AND fp IN (SELECT value FROM json_each(:ids)) GROUP BY 1, 2 LIMIT 20000`,
		{ ids: JSON.stringify(ids), seen_from: Math.max(range.from_ms, since + 1), to_ms: range.to_ms },
	);
	return rows.map((r) => ({ ...r, last_ts: Number(r.last_ts) }));
}

export async function runMetric(c: Ctx, metric: string): Promise<Result> {
	const def = METRIC[metric];
	if (!def) throw new MetricError(`Unknown metric "${metric}".`);
	if (c.dim && !def.dims?.includes(c.dim)) throw new MetricError(`${def.title} can't be broken down by ${c.dim}.`);
	if (c.f.grain === "hour") {
		if (!def.hourly)
			throw new MetricError(
				`${def.title} can't be charted by the hour: it is worked out per day. Send grain=day, or leave grain out.`,
			);
		if (dayList(c.f.from, c.f.to).length > MAX_HOURLY_DAYS)
			throw new MetricError(
				`Hourly charts cover at most ${MAX_HOURLY_DAYS} days. Narrow from and to, or send grain=day.`,
			);
	}
	if (def.needs === "funnel" && !c.funnel)
		throw new MetricError(
			`${def.title} needs a funnel: send funnel=<a saved funnel's id>. GET /api/games/${c.id}/funnels lists them.`,
		);
	if (def.needs === "retention" && !c.retention)
		throw new MetricError(
			`${def.title} needs a start and a return event: send start=<an event matcher as JSON> and back=<another>, like start={"type":"design","name":"tutorial_done"}&back={"type":"session_start"}.`,
		);
	if (def.needs === "field" && !(c.field && NAME.test(c.field)))
		throw new MetricError(
			`${def.title} needs the name of a numeric event field: send field=<a field name>, up to 64 letters, digits or . _ : / -.`,
		);
	if (c.dim === "field" && !(c.field && NAME.test(c.field)))
		throw new MetricError(
			`Splitting ${def.title} by field needs the name of the field: send field=<a field name>, up to 64 letters, digits or . _ : / -.`,
		);
	if (def.event === "custom" && def.kind === "series" && !c.event && c.dim !== "name")
		c = { ...c, dim: c.dim ?? "name" };
	return RUN[metric](c);
}

// --- headline numbers for a period, and the period before it

// Every figure here is the headline of a catalogue metric, read from that metric's own runner, so the Overview can
// never disagree with the chart behind it. The two install counts are the exception: they are period-wide.
export async function summary(c0: Ctx) {
	// Read side by side, so a batched read (src/reports.ts) waits for no extra round. With a reporting currency the main
	// one isn't used.
	const [reporting, main] = await Promise.all([reportingOf(c0), mainCurrency(c0)]);
	const cur = reporting ?? main;
	// event: cur pins both periods to one currency, so revenue is compared like with like. Converted, every currency is
	// in, at each day's rate.
	const c: Ctx = {
		...c0,
		f: { ...c0.f, grain: "day" },
		dim: null,
		event: reporting ? null : cur,
		reporting,
		memo: c0.memo ?? new Map(),
	};
	// Each period's revenue note: the currencies it left out.
	const notes: { current?: string; previous?: string } = {};
	const one = async (f: Filters, current: boolean) => {
		const cc = { ...c, f };
		const total = async (metric: string) => {
			const r = (await RUN[metric](cc)) as SeriesResult;
			if (metric === "revenue") notes[current ? "current" : "previous"] = r.note;
			return r.total;
		};
		const [
			active_installs,
			paying_installs,
			dauAvg,
			new_installs,
			sessions,
			session_length,
			stickiness,
			d1,
			d7,
			revenue,
			arpdau,
			error_free_sessions,
			errors,
			events,
		] = await Promise.all([
			periodInstalls(cc, ACTIVE),
			periodInstalls(cc, PAYING),
			total("dau"),
			total("new_installs"),
			total("sessions"),
			total("session_length"),
			total("stickiness"),
			total("d1"),
			total("d7"),
			total("revenue"),
			total("arpdau"),
			total("error_free_sessions"),
			total("errors"),
			total("events_total"),
		]);
		return {
			active_installs,
			paying_installs,
			dau: dauAvg ?? 0,
			new_installs: new_installs ?? 0,
			sessions: sessions ?? 0,
			session_length,
			stickiness,
			d1,
			d7,
			revenue: revenue ?? 0,
			arpdau,
			error_free_sessions,
			errors: errors ?? 0,
			events: events ?? 0,
		};
	};
	const len = dayList(c.f.from, c.f.to).length;
	const prev = { ...c.f, from: addDays(c.f.from, -len), to: addDays(c.f.from, -1) };
	const [current, previous, spark] = await Promise.all([one(c.f, true), one(prev, false), dau(c)]);
	return {
		currency: cur,
		/** Whether revenue is in the reporting currency, every currency converted (note: those left out). */
		converted: reporting !== null,
		...(notes.current ? { note: notes.current } : {}),
		/** What the previous period's revenue left out, so its change isn't read as like for like. */
		...(notes.previous ? { previous_note: `The period before (${prev.from} to ${prev.to}): ${notes.previous}` } : {}),
		range: { from: c.f.from, to: c.f.to },
		previous_range: { from: prev.from, to: prev.to },
		current,
		previous,
		dau_by_day: dayList(c.f.from, c.f.to).map((d) => spark.get(ALL)?.get(d) ?? 0),
	};
}

export type Summary = Awaited<ReturnType<typeof summary>>;

// --- plain-language findings

export type Insight = { tone: "good" | "bad" | "neutral"; title: string; detail: string; dashboard: string };

export async function insights(c: Ctx, s: Summary): Promise<Insight[]> {
	const out: Insight[] = [];
	const a = s.current;
	// Today isn't over, so a fall against the whole day before would say nothing: it is compared with itself.
	const onlyToday = s.range.from === s.range.to && s.range.to === today();
	const b = onlyToday ? a : s.previous;
	const pct = (x: number, y: number) => (y ? Math.round(((x - y) / y) * 100) : null);
	const change = pct(a.active_installs, b.active_installs);
	if (change !== null && Math.abs(change) >= 5) {
		out.push({
			tone: change > 0 ? "good" : "bad",
			dashboard: "engagement",
			title: `Players are ${change > 0 ? "up" : "down"} ${Math.abs(change)}%`,
			detail: `${a.active_installs.toLocaleString("en-US")} active players, against ${b.active_installs.toLocaleString("en-US")} in the period before.`,
		});
	}
	if (a.active_installs > 0 && b.active_installs === 0) {
		out.push({
			tone: "good",
			dashboard: "engagement",
			title: `${a.active_installs.toLocaleString("en-US")} player${a.active_installs === 1 ? "" : "s"}, up from none`,
			detail: "Nobody played in the period before.",
		});
	}
	// Two points or more, and more than chance would give with this many players: 3 of 32 against 2 of 97 says nothing.
	const d1 = (range: Summary["range"]) => retained({ ...c, dim: null, f: { ...c.f, ...range } }, 1);
	if (
		a.d1 !== null &&
		b.d1 !== null &&
		Math.abs(a.d1 - b.d1) >= 2 &&
		(compare((await d1(s.previous_range)).all, (await d1(s.range)).all).p ?? 1) < 0.05
	) {
		out.push({
			tone: a.d1 > b.d1 ? "good" : "bad",
			dashboard: "retention",
			title: `Day 1 retention ${a.d1 > b.d1 ? "rose" : "fell"} to ${Math.round(a.d1 * 10) / 10}%`,
			detail: `It was ${Math.round(b.d1 * 10) / 10}% in the period before. This is the share of new players who come back the next day.`,
		});
	}
	const funnel = await funnelRows({ ...c, dim: null });
	// The stage after which the largest share of players never appears again.
	const steps = funnel.map((r, i) => ({
		r,
		lost: r.drop ?? 0,
		enough: r.reached >= Math.max(10, funnel[0].reached * 0.05),
		last: i === funnel.length - 1,
	}));
	const wall = steps.filter((x) => x.enough && !x.last).sort((x, y) => y.lost - x.lost)[0];
	if (wall && wall.lost >= 6) {
		out.push({
			tone: "bad",
			dashboard: "progression",
			title: `Players drop off most at ${wall.r.stage}`,
			detail: `${Math.round(wall.lost)}% of the ${wall.r.reached.toLocaleString("en-US")} players who reached it haven't got to the next stage yet. Some may still be playing.`,
		});
	}
	if (a.error_free_sessions !== null && a.error_free_sessions < 98) {
		const { bad } = await sessionDaily({ ...c, dim: null });
		const hit = [...(bad.get(ALL)?.values() ?? [])].reduce((n, v) => n + v, 0);
		out.push({
			tone: "bad",
			dashboard: "quality",
			// With a handful of sessions a percentage is noise, so say the count.
			title:
				a.sessions < 20
					? `${a.errors} error${a.errors === 1 ? " was" : "s were"} reported`
					: `${Math.round((100 - a.error_free_sessions) * 10) / 10}% of sessions hit an error`,
			detail: `${hit.toLocaleString("en-US")} of ${a.sessions.toLocaleString("en-US")} sessions this period. The quality dashboard lists them by version.`,
		});
	}
	const rev = pct(a.revenue, b.revenue);
	if (a.revenue > 0 && rev !== null && Math.abs(rev) >= 10) {
		out.push({
			tone: rev > 0 ? "good" : "bad",
			dashboard: "monetization",
			title: `Revenue is ${rev > 0 ? "up" : "down"} ${Math.abs(rev)}%`,
			detail: `${a.revenue.toLocaleString("en-US")} ${s.currency} from ${a.paying_installs.toLocaleString("en-US")} paying players.`,
		});
	}
	const byCurrency = new Map<string, { earned: number; spent: number }>();
	for (const r of await economyRows({ ...c, dim: null })) {
		const e = byCurrency.get(r.currency) ?? { earned: 0, spent: 0 };
		e.earned += r.earned;
		e.spent += r.spent;
		byCurrency.set(r.currency, e);
	}
	for (const [name, e] of byCurrency) {
		if (e.earned > 0 && e.spent / e.earned < 0.6) {
			out.push({
				tone: "neutral",
				dashboard: "economy",
				title: `${name} is piling up`,
				detail: `Players earned ${Math.round(e.earned).toLocaleString("en-US")} and spent ${Math.round(e.spent).toLocaleString("en-US")}. They may be running out of things worth buying.`,
			});
			break;
		}
	}
	if (!out.length && a.events > 0)
		out.push({
			tone: "neutral",
			dashboard: "engagement",
			title: onlyToday ? "Nothing stands out yet today" : "Steady as she goes",
			detail: onlyToday
				? "Today isn't over, so it isn't compared with the day before."
				: "No big changes against the period before.",
		});
	return out.slice(0, 5);
}

// --- what exists in this game: filter options, event names, release days

// The field keys events of each name carried lately, the most used first, at most 50 pairs of name and key in all.
// Only the newest FIELD_KEYS_SAMPLE events within 30 days that have fields are read (through the project's ts index),
// so a busy game's load doesn't scan a month of events. A key NAME refuses can't be asked for, so it is left out.
const FIELD_KEYS_DAYS = 30;
const FIELD_KEYS_MAX = 50;
export const FIELD_KEYS_SAMPLE = 5000;
export async function fieldKeys(
	db: D1Database,
	id: string,
	sample = FIELD_KEYS_SAMPLE,
): Promise<Record<string, string[]>> {
	const rows = await projectQuery<{ name: string; key: string }>(
		db,
		id,
		`SELECT r.name AS name, j.key AS key
     FROM (SELECT name, fields FROM ev WHERE ts >= :since AND fields IS NOT NULL AND name IS NOT NULL
           ORDER BY ts DESC LIMIT :sample) AS r, json_each(r.fields) AS j
     GROUP BY r.name, j.key ORDER BY COUNT(*) DESC, r.name, j.key LIMIT ${FIELD_KEYS_MAX}`,
		{ since: Date.parse(`${addDays(today(), -FIELD_KEYS_DAYS)}T00:00:00Z`), sample },
	);
	// Event names are the game's own text: "constructor" or "__proto__" must be keys like any other, so a Map first.
	const out = new Map<string, string[]>();
	for (const r of rows) {
		if (!NAME.test(r.key)) continue;
		out.set(r.name, [...(out.get(r.name) ?? []), r.key]);
	}
	for (const keys of out.values()) keys.sort();
	return Object.fromEntries(out);
}

export async function meta(db: D1Database, id: string) {
	const since = addDays(today(), -120);
	// D1 limits how many SELECTs one UNION can hold, so these run side by side instead.
	const one = (kind: string, col: string, agg: string, where: string) =>
		projectQuery<{ v: string | null; n: number; d: string | null }>(
			db,
			id,
			`SELECT ${col} AS v, ${agg} AS n, MIN(day) AS d FROM ev WHERE day >= :since AND ${where} GROUP BY ${col}`,
			{ since },
		).then((r) => r.map((x) => ({ ...x, kind })));
	const rows = (
		await Promise.all([
			one("version", "version", "COUNT(DISTINCT install_id)", "1"),
			one("platform", "platform", "COUNT(DISTINCT install_id)", "1"),
			one("runtime", "runtime", "COUNT(DISTINCT install_id)", "1"),
			one("country", "country", "COUNT(DISTINCT install_id)", "country IS NOT NULL"),
			one("event", "name", "COUNT(*)", "type = 'design'"),
			one("stage", "name", "COUNT(DISTINCT install_id)", "type = 'progress'"),
			one("currency", "name", "COUNT(*)", "type = 'resource'"),
			one("money", "currency", "COUNT(*)", "type = 'business'"),
		])
	).flat();
	const pick = (kind: string) =>
		rows
			.filter((r) => r.kind === kind && r.v !== null)
			.sort((a, b) => b.n - a.n)
			.map((r) => String(r.v));
	const [first] = await projectQuery<{ d: string | null; n: number }>(
		db,
		id,
		"SELECT MIN(first_day) AS d, COUNT(*) AS n FROM inst",
	);
	return {
		fields: await fieldKeys(db, id),
		/** The reporting currency money is shown in, every currency converted; null keeps each apart. */
		reporting: await reportingCurrency(db),
		platforms: pick("platform"),
		runtimes: pick("runtime"),
		countries: pick("country"),
		events: pick("event"),
		stages: pick("stage"),
		currencies: pick("currency"),
		money: pick("money"),
		versions: rows
			.filter((r) => r.kind === "version")
			.sort((a, b) => (String(a.d) < String(b.d) ? -1 : 1))
			.map((r) => ({ version: String(r.v), first_day: String(r.d), installs: r.n })),
		first_day: first?.d ?? null,
		installs: Number(first?.n ?? 0),
	};
}

// --- what is happening right now

export async function live(db: D1Database, id: string, since: number) {
	const now = Date.now();
	const from = Math.max(since, now - 120000);
	const [events, [active], minutes, stages] = await Promise.all([
		projectQuery(
			db,
			id,
			"SELECT type, name, status, value, platform, country, version, ts, substr(session_id, -6) AS session FROM ev WHERE ts > :after AND ts <= :now AND type != 'perf' ORDER BY ts DESC LIMIT 400",
			{ after: from, now },
		),
		projectQuery<{ n: number; sessions: number }>(
			db,
			id,
			"SELECT COUNT(DISTINCT install_id) AS n, COUNT(DISTINCT session_id) AS sessions FROM ev WHERE ts > :after AND ts <= :now",
			{ after: now - 300000, now },
		),
		projectQuery<{ m: number; n: number; installs: number }>(
			db,
			id,
			"SELECT CAST(ts / 60000 AS INTEGER) AS m, COUNT(*) AS n, COUNT(DISTINCT install_id) AS installs FROM ev WHERE ts > :after AND ts <= :now GROUP BY m ORDER BY m",
			{ after: now - 1800000, now },
		),
		projectQuery<{ name: string; n: number }>(
			db,
			id,
			"SELECT name, COUNT(DISTINCT install_id) AS n FROM ev WHERE type = 'progress' AND ts > :after AND ts <= :now GROUP BY name ORDER BY n DESC LIMIT 12",
			{ after: now - 900000, now },
		),
	]);
	const byMinute = new Map(minutes.map((m) => [Number(m.m), m]));
	const nowMin = Math.floor(now / 60000);
	return {
		now,
		active_installs: Number(active?.n ?? 0),
		active_sessions: Number(active?.sessions ?? 0),
		events: events.reverse(),
		per_minute: Array.from({ length: 30 }, (_, i) => {
			const m = byMinute.get(nowMin - 29 + i);
			return { t: (nowMin - 29 + i) * 60000, events: Number(m?.n ?? 0), installs: Number(m?.installs ?? 0) };
		}),
		stages,
	};
}

// --- integration health: is the game's SDK sending, and what was turned away

/** An event as the inspector shows it: `fields` is the stored JSON text. */
export type InspectedEvent = {
	type: string;
	name: string | null;
	status: string | null;
	value: number | null;
	item: string | null;
	currency: string | null;
	fields: string | null;
	detail: string | null;
	platform: string;
	runtime: string;
	version: string;
	country: string | null;
	ts: number;
};

const SDK_ROWS = 20; // the SDK ids a report lists; the rest are counted

// The time of the last event of each type, one scalar subquery per type: each is a seek on events_by_type_ts
// (project_id, type, ts), so the cost doesn't grow with the size of the game's history. The types are constants.
export const LAST_EVENT_SQL = `SELECT ${EVENT_TYPES.map((t) => `(SELECT MAX(ts) FROM ev WHERE type = '${t}') AS ${t}`).join(", ")}`;

/** How the game's batches fared from the day `since` on, by day and reason ("ok" and the refusals), oldest day first,
 *  with each day's first sample. */
export const healthCounts = (db: D1Database, id: string, since: string) =>
	projectQuery<{ day: string; reason: string; n: number; sample: string | null }>(
		db,
		id,
		"SELECT day, reason, n, sample FROM health WHERE day >= :since AND reason NOT LIKE 'sdk:%' ORDER BY day, reason",
		{ since },
	);

export async function health(db: D1Database, id: string) {
	const since = addDays(today(), -6);
	const [counts, sdks, [sdkTotal], [last], events] = await Promise.all([
		healthCounts(db, id, since),
		projectQuery<{ sdk: string; n: number; last_day: string }>(
			db,
			id,
			`SELECT substr(reason, 5) AS sdk, SUM(n) AS n, MAX(day) AS last_day FROM health
       WHERE day >= :since AND reason LIKE 'sdk:%' GROUP BY reason ORDER BY SUM(n) DESC, reason LIMIT ${SDK_ROWS}`,
			{ since },
		),
		projectQuery<{ n: number }>(
			db,
			id,
			"SELECT COUNT(DISTINCT reason) AS n FROM health WHERE day >= :since AND reason LIKE 'sdk:%'",
			{ since },
		),
		projectQuery<Record<string, number | null>>(db, id, LAST_EVENT_SQL),
		projectQuery<InspectedEvent>(
			db,
			id,
			"SELECT type, name, status, value, item, currency, fields, detail, platform, runtime, version, country, ts FROM ev ORDER BY ts DESC LIMIT 50",
		),
	]);
	return {
		// Batches by reason and day ("ok" and the refusals), oldest day first. The sample is the day's first.
		counts,
		// "ts/1.0.0" and the like, busiest first, with the batches counted over the week and the last day seen.
		sdks,
		// How many more ids there were than the report lists.
		sdks_more: Math.max(0, Number(sdkTotal?.n ?? 0) - SDK_ROWS),
		last_event: Object.fromEntries(Object.entries(last ?? {}).filter((e): e is [string, number] => e[1] !== null)),
		latest_sdks: SDK_VERSIONS,
		events,
	};
}

export type HealthReport = Awaited<ReturnType<typeof health>>;

// --- A/B results: one row per variant

/** What the A/B results read about an experiment. */
type Judged = {
	id: string;
	goal: string | null;
	variants: { name: string; weight: number }[];
	/** Where its revenue's conversion starts (with a reporting currency); left out, the day it stopped or today. */
	started_at?: number | null;
	stopped_at: number | null;
	/** A draft has no installs yet: its rows of zeros need no query. */
	status?: "draft" | "running" | "stopped";
};
type ResultRow = Record<string, number | string | null>;

/** The days a judged experiment counts: from its start to the day it stopped (today, while it runs). */
const judgedDays = (e: Judged, now: number) => {
	const end = e.stopped_at ?? now;
	return { from: iso(Math.min(e.started_at ?? end, end)), until: iso(end) };
};

/** The conversion the experiments' revenue needs, over the days they count: one query (loadConversion). */
async function experimentMoney(db: D1Database, list: Judged[], now: number): Promise<Converter | null> {
	const days = list.filter((e) => e.status !== "draft").map((e) => judgedDays(e, now));
	if (!days.length) return null;
	// biome-ignore lint/complexity/useMathMinMax: days are "2026-12-03" strings; Math.min would turn them into NaN
	const from = days.map((d) => d.from).reduce((a, b) => (a < b ? a : b));
	// biome-ignore lint/complexity/useMathMinMax: as above
	const until = days.map((d) => d.until).reduce((a, b) => (a > b ? a : b));
	return loadConversion(db, from, until);
}

/** One row per variant, in the experiment's order (the first is the control), counting each install from the day it
 *  was assigned to the day the test stopped (the day of `now` while it runs). A variant no install was assigned to
 *  still gets its row of zeros. The sums and sums of squares feed the tests on means in src/explain.ts. */
export async function experimentResults(
	db: D1Database,
	id: string,
	experiment: Judged,
	now = Date.now(),
): Promise<ExperimentResults> {
	const money = await experimentMoney(db, [experiment], now);
	const read = resultsRead(experiment, now, money);
	return resultsOf(experiment, read ? await projectQuery<ResultRow>(db, id, read.sql, read.values) : []);
}

// What a purchase adds to an install's revenue. With a reporting currency, each purchase converted at its currency's
// factor for its day (convertSql's factors, looked up by day and currency: the events here are sought by install, not
// by day), a currency without a rate adding nothing. Without one, only the game's main currency: its most frequent
// purchase currency over the 120 days to now, the one the admin's A/B tests page labels revenue with (meta's money),
// read through events_by_type_ts.
const MAIN_MONEY = `main AS (SELECT currency FROM ev WHERE type = 'business' AND ts >= :money_since
	GROUP BY currency ORDER BY COUNT(*) DESC, currency LIMIT 1)`;
const revenueSql = (money: Converter | null) =>
	money
		? `SUM(CASE WHEN e.type = 'business' THEN e.value * json_extract(:fx, '$."' || e.day || '".k.' || e.currency) END)`
		: "SUM(CASE WHEN e.type = 'business' AND e.currency = (SELECT currency FROM main) THEN e.value ELSE 0 END)";

// The read behind experimentResults, or null for a draft.
function resultsRead(
	experiment: Judged,
	now: number,
	money: Converter | null,
): { sql: string; values: Record<string, unknown> } | null {
	if (experiment.status === "draft") return null;
	const goal = experiment.goal;
	const prefix = goal?.endsWith("*") ?? false;
	const { from, until } = judgedDays(experiment, now);
	// The last day an install may have joined to count for day 1 or day 7: that day must be over. While the test runs,
	// today isn't, so one day earlier; a stopped test counts its stop day, with events up to the stop.
	const running = experiment.stopped_at === null ? 1 : 0;
	// Aliases no view has (arm, joined, sess, ...) keep each name in the outer query unambiguous. A session with an error
	// or a critical error isn't error-free, as error_free_sessions counts it.
	return {
		sql: `WITH a AS (SELECT install_id, variant, day FROM asg WHERE experiment = :experiment AND day <= :until),
       ${money ? "" : `${MAIN_MONEY},`}
       per AS (
         SELECT a.variant AS arm, a.day AS joined,
           COUNT(DISTINCT e.session_id) AS sess,
           COUNT(DISTINCT CASE WHEN e.type = 'error' AND e.status IN ('error', 'critical') THEN e.session_id END) AS bad,
           MAX(e.day = date(a.day, '+1 day')) AS back1, MAX(e.day = date(a.day, '+7 day')) AS back7,
           COALESCE(${revenueSql(money)}, 0) AS rev,
           MAX(e.type = 'business') AS paid,
           MAX(e.type = 'design' AND :goal IS NOT NULL AND (CASE WHEN :goal_is_prefix THEN substr(e.name, 1, length(:goal)) = :goal ELSE e.name = :goal END)) AS hit,
           COALESCE(SUM(e.type = 'progress' AND e.status = 'complete'), 0) AS done
         FROM a LEFT JOIN ev e ON e.install_id = a.install_id AND e.day >= a.day AND e.day <= :until
         GROUP BY 1, a.install_id)
     SELECT arm, COUNT(*) AS installs,
       SUM(joined <= :d1_by) AS d1_eligible, SUM(CASE WHEN joined <= :d1_by THEN back1 ELSE 0 END) AS d1,
       SUM(joined <= :d7_by) AS d7_eligible, SUM(CASE WHEN joined <= :d7_by THEN back7 ELSE 0 END) AS d7,
       SUM(sess) AS sess, SUM(bad) AS bad, SUM(rev) AS rev, SUM(rev * rev) AS rev_sq, SUM(paid) AS payers, SUM(hit) AS hit,
       SUM(done) AS done, SUM(done * done) AS done_sq
     FROM per GROUP BY 1`,
		values: {
			experiment: experiment.id,
			until,
			d1_by: addDays(until, -1 - running),
			d7_by: addDays(until, -7 - running),
			goal: goal ? (prefix ? goal.slice(0, -1) : goal) : null,
			goal_is_prefix: prefix ? 1 : 0,
			...(money ? { fx: factors(money, dayList(from, until)) } : { money_since: Date.parse(addDays(iso(now), -120)) }),
		},
	};
}

// The rows of one variant each, in the experiment's order, from what resultsRead read.
function resultsOf(experiment: Judged, rows: ResultRow[]): ExperimentResults {
	const byArm = new Map(rows.map((r) => [String(r.arm), r]));
	const num = (v: number | string | null | undefined) => Number(v ?? 0);
	const per = (sum: number, installs: number) => (installs ? Math.round((sum / installs) * 100) / 100 : 0);
	return experiment.variants.map((v) => {
		const r = byArm.get(v.name) ?? {};
		const installs = num(r.installs),
			sessions = num(r.sess),
			revenue = num(r.rev),
			completes = num(r.done);
		return {
			variant: v.name,
			weight: v.weight,
			installs,
			d1: { n: num(r.d1), of: num(r.d1_eligible) },
			d7: { n: num(r.d7), of: num(r.d7_eligible) },
			goal: { n: num(r.hit), of: installs },
			payers: { n: num(r.payers), of: installs },
			error_free: { n: sessions - num(r.bad), of: sessions },
			sessions_per_install: per(sessions, installs),
			revenue_per_install: per(revenue, installs),
			stages_per_install: per(completes, installs),
			revenue,
			revenue_sq: num(r.rev_sq),
			completes,
			completes_sq: num(r.done_sq),
		};
	});
}

/** The game's new installs a day over the 30 days to `now`, as new_installs counts them: how fast a test fills, for the
 *  days a verdict says are left.
 *  ponytail: the whole game's installs, not the experiment's audience; traffic is the only narrowing applied. */
export async function newInstallsPerDay(db: D1Database, id: string, now = Date.now()): Promise<number> {
	const to = iso(now);
	const f: Filters = { from: addDays(to, -29), to, platform: null, runtime: null, version: null, country: null };
	const installs = await runMetric({ db, id, f }, "new_installs");
	return installs.kind === "series" ? (installs.total ?? 0) / 30 : 0;
}

// The verdict on an experiment's results, under its saved plan (defaultPlan(goal) until it has one).
const verdictOf = (e: Experiment, results: ExperimentResults, perDay: number) =>
	explain(results, e.plan ?? defaultPlan(e.goal), perDay, e.traffic, e.goal, e.status === "stopped");

/** An experiment's results and the verdict on them, under its saved plan (defaultPlan(goal) until it has one): what the
 *  Experiments page shows. One query, none for a draft. */
export async function judgeExperiment(
	db: D1Database,
	id: string,
	e: Experiment,
	newInstallsPerDay: number,
	now = Date.now(),
): Promise<{ results: ExperimentResults; verdict: Verdict }> {
	const results = await experimentResults(db, id, e, now);
	return { results, verdict: verdictOf(e, results, newInstallsPerDay) };
}

/** judgeExperiment for several experiments of one game, read in one D1 batch after the read of the conversion their
 *  revenue needs: two queries however many experiments (none for the results when every one is a draft). What the
 *  experiments list shows, the daily review acts on and the experiment alert watches. In the order given. */
export async function judgeExperiments(
	db: D1Database,
	id: string,
	list: Experiment[],
	newInstallsPerDay: number,
	now = Date.now(),
): Promise<{ e: Experiment; results: ExperimentResults; verdict: Verdict }[]> {
	const money = await experimentMoney(db, list, now);
	const reads = list.map((e) => resultsRead(e, now, money));
	const rows = await projectQueries<ResultRow>(
		db,
		id,
		reads.filter((r) => r !== null),
	);
	let next = 0;
	return list.map((e, i) => {
		const results = resultsOf(e, reads[i] ? rows[next++] : []);
		return { e, results, verdict: verdictOf(e, results, newInstallsPerDay) };
	});
}
