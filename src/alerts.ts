// Alerts: a rule over one game's numbers that tells its channels when the rule starts to hold, again every 24 hours
// while it keeps holding, and once when it stops. checkAlertRule reads a rule from outside, evaluate says what a rule
// sees now, transition says whether that is news, and the routes below keep a game's alerts. The jobs that check them
// on a schedule are in src/jobs/alerts.ts.
//
// Every value comes from a catalogue metric's runner (runMetric), the error groups (src/errors.ts), the experiments'
// verdicts or the reads the Setup page shows (the last event of each type, the refused batches): an alert never writes
// a query of its own over events, so it can't disagree with the chart behind it. Every read is bounded in time, except
// the last event's, which is one index seek per event type. Sentences hold game text (event names, error messages,
// segment names) as plain text: each channel escapes it for its own markup (src/notify.ts).

import { NAME } from "../sdk/wire.ts";
import { body, json } from "./api.ts";
import {
	ALERT_KINDS,
	type AlertRule,
	alertable,
	MAX_ALERT_CHANNELS,
	METRIC,
	type MetricDef,
	type Unit,
} from "./catalogue.ts";
import { listExperiments } from "./config.ts";
import { projectQuery, randomHex } from "./db.ts";
import { listErrors } from "./errors.ts";
import { HttpError } from "./http.ts";
import {
	addDays,
	type Ctx,
	errorGroups,
	type Filters,
	healthCounts,
	judgeExperiments,
	LAST_EVENT_SQL,
	newInstallsPerDay,
	runMetric,
	type SeriesResult,
} from "./metrics.ts";
import { checkChannelIds } from "./notify.ts";
import { makerId } from "./reports.ts";
import type { RouteCtx } from "./routes.ts";
import { getSaved } from "./saved.ts";
import type { SegmentDef } from "./segments.ts";

export const MAX_ALERTS = 50;
/** Alerts a game may have that are checked every 5 minutes: they share the alerts-fast job across every game. */
export const MAX_FAST_ALERTS = 5;
const MAX_NAME = 80;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The days before yesterday an anomaly compares it with, and how many of them must have a value. */
const HISTORY_DAYS = 28;
const MIN_HISTORY = 14;
/** How far back a new error group may not have been seen, and the period a regression is looked for in. */
const ERROR_DAYS = 28;
/** A message quoted in a sentence is cut to this many characters. */
const QUOTED = 200;
/** The verdicts that answer an experiment's question (or say it can't be answered as it stands). */
const ANSWERS: readonly string[] = ["winner", "loser", "no_difference", "guardrail", "broken_split"];

/** The most D1 queries evaluate spends on a rule: what the alert jobs budget for it. The test that runs every kind
 *  measures them: a metric's runner takes at most 3 (arpdau and arppu; 2 by the hour), the error groups 4, a
 *  regression check 6 and the experiments 4 (their list, the new installs, the reporting currency with its rates, and
 *  one batch of every running experiment's results). */
export function evaluationQueries(rule: AlertRule): number {
	switch (rule.kind) {
		case "threshold":
			return rule.window === "1h" ? 2 : 3;
		case "change":
			return 6;
		case "anomaly":
			return 3;
		case "quiet":
		case "refusals":
			return 1;
		case "new_error":
			return 4;
		case "regressed_error":
			return 6;
		case "experiment":
			return 4;
	}
}

/** fast rules are checked every 5 minutes, daily ones each day from 01:00 UTC. */
const cadenceOf = (rule: AlertRule): "fast" | "daily" =>
	(rule.kind === "threshold" && rule.window === "1h") || rule.kind === "quiet" || rule.kind === "refusals"
		? "fast"
		: "daily";

// --- reading a rule

const bad = (message: string) => new HttpError(400, message);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const quoted = (v: unknown) => JSON.stringify(String(v).slice(0, 64));

function oneOf<T extends string>(value: unknown, allowed: readonly T[], name: string): T {
	const found = allowed.find((a) => a === value);
	if (found === undefined) throw bad(`${name} must be ${allowed.slice(0, -1).join(", ")} or ${allowed.at(-1)}.`);
	return found;
}

function numberIn(value: unknown, name: string, min: number, max: number, whole = false): number {
	if (
		typeof value !== "number" ||
		!Number.isFinite(value) ||
		value < min ||
		value > max ||
		(whole && !Number.isInteger(value))
	)
		throw bad(`${name} must be a ${whole ? "whole " : ""}number from ${min} to ${max}.`);
	return value;
}

function metricOf(rule: Record<string, unknown>, byHour: boolean): string {
	const id = rule.metric;
	if (typeof id !== "string" || !Object.hasOwn(METRIC, id))
		throw bad(`Unknown metric ${quoted(id)}: send a metric id from the catalogue, like dau, d1 or errors.`);
	const def = METRIC[id];
	if (!alertable(def))
		throw bad(
			`${def.title} can't be watched by an alert: only a metric with one number a period can, like dau, d1 or errors.`,
		);
	if (byHour && !alertable(def, true))
		throw bad(`${def.title} isn't counted by the hour, so it can't be checked over 1h: use a window of 24h or 7d.`);
	return id;
}

function segmentOf(rule: Record<string, unknown>): { segment?: string } {
	if (rule.segment === undefined || rule.segment === null || rule.segment === "") return {};
	if (typeof rule.segment !== "string" || !NAME.test(rule.segment))
		throw bad("segment must be a saved segment's id, or left out for every player.");
	return { segment: rule.segment };
}

/** The rule as it is stored: only what its kind needs, every number in range. Throws an HttpError (400) saying what to
 *  send instead. A segment is checked for shape only: the routes look it up. */
export function checkAlertRule(rule: unknown): AlertRule {
	if (!isObject(rule)) throw bad('Send rule as an object with a kind, like { "kind": "quiet", "hours": 6 }.');
	const kind = oneOf(rule.kind, ALERT_KINDS, "kind");
	switch (kind) {
		case "threshold": {
			const metric = metricOf(rule, rule.window === "1h");
			return {
				kind,
				metric,
				...segmentOf(rule),
				window: oneOf(rule.window, ["1h", "24h", "7d"] as const, "window"),
				op: oneOf(rule.op, [">", "<"] as const, "op"),
				value: numberIn(rule.value, "value", -1e12, 1e12),
			};
		}
		case "change":
			return {
				kind,
				metric: metricOf(rule, false),
				...segmentOf(rule),
				window: oneOf(rule.window, ["24h", "7d"] as const, "window"),
				pct: numberIn(rule.pct, "pct", 1, 1000),
			};
		case "anomaly":
			return {
				kind,
				metric: metricOf(rule, false),
				...segmentOf(rule),
				sd: rule.sd === undefined ? 3 : numberIn(rule.sd, "sd", 1, 10),
			};
		case "quiet":
			return { kind, hours: numberIn(rule.hours, "hours", 1, 168, true) };
		case "refusals":
			return { kind, min: numberIn(rule.min, "min", 1, 1_000_000, true) };
		default:
			return { kind };
	}
}

// --- when to notify

/** What a check means for the people the alert tells, from its state and what they last heard (`told`, which a mute
 *  can leave behind): the first check that fires is news, and the first that doesn't, once they heard it fire, says
 *  it is over (also when it got better while muted: at the first check after the mute). While it keeps firing there
 *  is a reminder, and the first check after a mute that hid the news is one. A daily alert reminds at its first check
 *  in each daily period after the one it last told in (`dailyPeriod` is when the current one started), so at the same
 *  check of each day whatever time the job gets to it; a fast alert (`dailyPeriod` null) reminds 24 hours after it
 *  last told. */
export function transition(
	prev: { state: string; told: string; last_notified: number | null },
	firing: boolean,
	now: number,
	dailyPeriod: number | null,
): "notify_fire" | "notify_reminder" | "notify_resolve" | "none" {
	if (!firing) return prev.told === "firing" ? "notify_resolve" : "none";
	if (prev.told !== "firing") return prev.state === "firing" ? "notify_reminder" : "notify_fire";
	if (prev.state !== "firing") return "notify_fire";
	if (prev.last_notified === null) return "notify_reminder";
	const remind = dailyPeriod === null ? now - prev.last_notified >= DAY : prev.last_notified < dailyPeriod;
	return remind ? "notify_reminder" : "none";
}

// --- what a rule sees

export type Seen = {
	firing: boolean;
	value: number | null;
	/** What it saw, as a finding. */
	sentence: string;
	/** Where in the admin to look. */
	url: string;
	/** What the next check needs from this one (refusals only). */
	memo?: string | null;
};
type Extra = {
	/** The saved segment a metric rule narrows to (its definition and name), read by the caller; null when deleted. */
	segment?: { def: SegmentDef; name: string } | null;
	/** What the previous check kept (see Seen.memo). */
	memo?: string | null;
	/** The admin's address, which the link starts with. */
	origin?: string;
	/** The reporting currency (src/fx.ts), read by the alert jobs with the alerts due; left out, a money metric reads it. */
	reporting?: string | null;
};
type Found = Omit<Seen, "url">;

/** What `rule` sees in the game as of `now`. Never sends anything. */
export async function evaluate(
	env: Env,
	projectId: string,
	rule: AlertRule,
	now: number,
	extra: Extra = {},
): Promise<Seen> {
	const at = (page: string) => `${extra.origin ?? ""}/#/g/${projectId}/${page}`;
	switch (rule.kind) {
		case "threshold":
		case "change":
		case "anomaly": {
			const url = at(`explore?m=${rule.metric}`);
			const reporting = extra.reporting === undefined ? {} : { reporting: extra.reporting };
			if (!rule.segment) return { ...(await watch(env, projectId, rule, now, { segment: null, ...reporting })), url };
			if (!extra.segment)
				return {
					firing: false,
					value: null,
					url,
					sentence: `The segment ${rule.segment} this alert narrows to was deleted. Edit the alert to choose another.`,
				};
			const seen = await watch(env, projectId, rule, now, { segment: extra.segment.def, ...reporting });
			return { ...seen, url, sentence: `Segment “${extra.segment.name}”: ${seen.sentence}` };
		}
		case "quiet":
			return { ...(await quiet(env, projectId, rule.hours, now)), url: at("setup") };
		case "refusals":
			return { ...(await refusals(env, projectId, rule.min, now, extra.memo ?? null)), url: at("setup") };
		case "new_error":
			return { ...(await newErrors(env, projectId, now)), url: at("errors") };
		case "regressed_error":
			return { ...(await regressed(env, projectId, now)), url: at("errors") };
		case "experiment":
			return { ...(await answered(env, projectId, now)), url: at("tests") };
	}
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const utc = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const cut = (text: string) => (text.length > QUOTED ? `${text.slice(0, QUOTED - 1)}…` : text);
// "Errors were", "Day 1 retention was".
const verb = (title: string) => (/[^s]s$/.test(title) ? "were" : "was");

// The decimals a unit is shown with, and what follows the number; any other unit gets two and nothing.
const SHOWN: Partial<Record<Unit, [digits: number, after: string]>> = {
	count: [1, ""],
	percent: [1, "%"],
	seconds: [1, " s"],
	ms: [0, " ms"],
	mb: [1, " MB"],
};
/** A value as a sentence shows it, in its unit. */
function show(v: number, unit: Unit): string {
	const [digits, after] = SHOWN[unit] ?? [2, ""];
	return v.toLocaleString("en-US", { maximumFractionDigits: digits }) + after;
}

const filters = (from: string, to: string, grain?: "hour"): Filters => ({
	from,
	to,
	platform: null,
	runtime: null,
	version: null,
	country: null,
	...(grain ? { grain } : {}),
});

/** What a metric rule's check narrows to, and the reporting currency the job read with it (left out, the runner reads
 *  it). */
type On = { segment: SegmentDef | null; reporting?: string | null };

async function series(env: Env, id: string, metric: string, f: Filters, on: On) {
	const c: Ctx = {
		db: env.DB,
		id,
		f,
		segment: on.segment,
		...(on.reporting === undefined ? {} : { reporting: on.reporting }),
	};
	const r = await runMetric(c, metric);
	// checkAlertRule lets only series through.
	if (r.kind !== "series") throw new Error(`${metric} is not a series.`);
	return r;
}
const line = (r: SeriesResult) => r.series[0]?.values ?? [];

type MetricRule = Extract<AlertRule, { metric: string }>;

function watch(env: Env, id: string, rule: MetricRule, now: number, on: On): Promise<Found> {
	const def = METRIC[rule.metric];
	if (rule.kind === "threshold") return threshold(env, id, rule, def, now, on);
	if (rule.kind === "change") return change(env, id, rule, def, now, on);
	return anomaly(env, id, rule, def, now, on);
}

async function threshold(
	env: Env,
	id: string,
	rule: Extract<AlertRule, { kind: "threshold" }>,
	def: MetricDef,
	now: number,
	on: On,
): Promise<Found> {
	const today = iso(now);
	const yesterday = addDays(today, -1);
	let value: number | null;
	let when: string;
	if (rule.window === "1h") {
		// The last full hour, read from the hourly series of its day (and the day before, just after midnight).
		const hour = new Date(now - HOUR).toISOString().slice(0, 13);
		const r = await series(env, id, rule.metric, filters(iso(now - HOUR), today, "hour"), on);
		const i = r.days.indexOf(hour);
		value = i < 0 ? null : (line(r)[i] ?? null);
		when = `in the hour to ${String(new Date(now).getUTCHours()).padStart(2, "0")}:00 UTC`;
	} else if (rule.window === "24h") {
		value = (await series(env, id, rule.metric, filters(yesterday, yesterday), on)).total;
		when = "yesterday";
	} else {
		const r = await series(env, id, rule.metric, filters(addDays(today, -7), yesterday), on);
		value = r.total;
		when =
			r.totalLabel === "total"
				? "in the last 7 days"
				: r.totalLabel === "avg per day"
					? "a day on average over the last 7 days"
					: "over the last 7 days";
	}
	if (value === null) return { firing: false, value, sentence: `${def.title} had no value ${when}.` };
	const firing = rule.op === ">" ? value > rule.value : value < rule.value;
	const side = rule.op === ">" ? "above" : "below";
	return {
		firing,
		value,
		sentence: `${def.title} ${verb(def.title)} ${show(value, def.unit)} ${when}, ${firing ? "" : "not "}${side} ${show(rule.value, def.unit)}.`,
	};
}

async function change(
	env: Env,
	id: string,
	rule: Extract<AlertRule, { kind: "change" }>,
	def: MetricDef,
	now: number,
	on: On,
): Promise<Found> {
	const today = iso(now);
	const day = rule.window === "24h";
	// Each window's headline, as the metric's chart totals it: the day itself, or the 7 days' total, average or ratio.
	const [cur, prev] = day
		? [addDays(today, -1), addDays(today, -2)].map((d) => filters(d, d))
		: [filters(addDays(today, -7), addDays(today, -1)), filters(addDays(today, -14), addDays(today, -8))];
	const a = (await series(env, id, rule.metric, cur, on)).total;
	const b = (await series(env, id, rule.metric, prev, on)).total;
	const when = day ? "yesterday" : "in the last 7 days";
	const before = day ? "the day before" : "the 7 days before";
	if (a === null || b === null || b === 0)
		return {
			firing: false,
			value: null,
			sentence: `${def.title} ${when} can't be compared with ${before}: ${b === 0 ? "it was 0 then" : "there is no value to compare"}.`,
		};
	const pct = Math.round(((a - b) / b) * 1000) / 10;
	// Worse is a fall for a metric where up is good, a rise where down is good, and either where neither is.
	const firing =
		def.good === "up" ? pct <= -rule.pct : def.good === "down" ? pct >= rule.pct : Math.abs(pct) >= rule.pct;
	const whole = Math.round(Math.abs(pct));
	return {
		firing,
		value: pct,
		sentence: whole
			? `${def.title} ${pct < 0 ? "fell" : "rose"} ${whole}% ${when}, to ${show(a, def.unit)} from ${show(b, def.unit)}.`
			: `${def.title} held at ${show(a, def.unit)} ${when}, against ${show(b, def.unit)} ${before}.`,
	};
}

async function anomaly(
	env: Env,
	id: string,
	rule: Extract<AlertRule, { kind: "anomaly" }>,
	def: MetricDef,
	now: number,
	on: On,
): Promise<Found> {
	const yesterday = addDays(iso(now), -1);
	const values = line(await series(env, id, rule.metric, filters(addDays(yesterday, -HISTORY_DAYS), yesterday), on));
	const value = values.at(-1) ?? null;
	// The days before the game had a value aren't history.
	const before = values.slice(0, -1);
	const first = before.findIndex((v) => v !== null && v !== 0);
	const history = first < 0 ? [] : before.slice(first).filter((v): v is number => v !== null);
	if (value === null || history.length < MIN_HISTORY)
		return {
			firing: false,
			value,
			sentence: `${def.title} has ${plural(history.length, "day")} of history before yesterday: an anomaly needs ${MIN_HISTORY} of the ${HISTORY_DAYS}.`,
		};
	const mean = history.reduce((s, v) => s + v, 0) / history.length;
	const sd = Math.sqrt(history.reduce((s, v) => s + (v - mean) ** 2, 0) / history.length);
	// The usual range is one standard deviation either side, in whole numbers for a count.
	const [lo, hi] = def.unit === "count" ? [Math.floor(mean - sd), Math.ceil(mean + sd)] : [mean - sd, mean + sd];
	const usual = `usually ${show(Math.max(0, lo), def.unit)} to ${show(hi, def.unit)}`;
	const low = value < mean - rule.sd * sd;
	const high = value > mean + rule.sd * sd;
	// Only in the metric's bad direction, or in either where it has none.
	const firing = (low && def.good !== "down") || (high && def.good !== "up");
	const days = history.length;
	const shown = show(value, def.unit);
	const sentence = low
		? `${def.title} fell to ${shown} yesterday, ${value < Math.min(...history) ? `its lowest in ${days} days` : "below its usual range"} (${usual}).`
		: high
			? `${def.title} rose to ${shown} yesterday, ${value > Math.max(...history) ? `its highest in ${days} days` : "above its usual range"} (${usual}).`
			: `${def.title} ${verb(def.title)} ${shown} yesterday (${usual}).`;
	return { firing, value, sentence };
}

async function quiet(env: Env, id: string, hours: number, now: number): Promise<Found> {
	// The Setup page's read: the newest event of each type, one index seek each.
	const [row] = await projectQuery<Record<string, number | null>>(env.DB, id, LAST_EVENT_SQL);
	const times = Object.values(row ?? {}).filter((t): t is number => typeof t === "number");
	if (!times.length) return { firing: false, value: null, sentence: "The game hasn't sent any events yet." };
	const last = Math.max(...times);
	const since = Math.max(0, now - last);
	const value = Math.floor(since / HOUR);
	if (since >= hours * HOUR)
		return {
			firing: true,
			value,
			sentence: `No events for ${plural(value, "hour")}: the last one arrived at ${utc(last)}.`,
		};
	const ago = since >= HOUR ? plural(value, "hour") : plural(Math.floor(since / MINUTE), "minute");
	return { firing: false, value, sentence: `The last event arrived ${ago} ago, at ${utc(last)}.` };
}

// One check's count of refused batches, by day: what the next check compares with.
type Sample = { ts: number; days: [string, number][] };
function samplesOf(memo: string | null): Sample[] {
	try {
		const list: unknown = JSON.parse(memo ?? "[]");
		return Array.isArray(list)
			? list.filter((s): s is Sample => isObject(s) && typeof s.ts === "number" && Array.isArray(s.days))
			: [];
	} catch {
		return [];
	}
}

// Refused batches are counted per game and day (ingest_health), not per hour: each check keeps the day's count, and
// the count an hour ago is the newest kept check at least an hour old (or, in the first hour, the oldest).
async function refusals(env: Env, id: string, min: number, now: number, memo: string | null): Promise<Found> {
	const counts = new Map<string, number>();
	for (const r of await healthCounts(env.DB, id, addDays(iso(now), -1)))
		if (r.reason !== "ok") counts.set(r.day, (counts.get(r.day) ?? 0) + Number(r.n));
	// A check more than two hours old (the job fell behind) is too far back to stand for the last hour.
	const kept = samplesOf(memo).filter((s) => s.ts < now && now - s.ts <= 2 * HOUR);
	const older = kept.filter((s) => now - s.ts >= HOUR);
	const base = older.at(-1) ?? kept[0];
	const next: Sample[] = [...older.slice(-1), ...kept.filter((s) => now - s.ts < HOUR), { ts: now, days: [...counts] }];
	const nextMemo = JSON.stringify(next);
	const batches = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "batch was" : "batches were"}`;
	if (!base)
		return {
			firing: false,
			value: null,
			memo: nextMemo,
			sentence: `Counting starts with this check: ${batches(counts.get(iso(now)) ?? 0)} refused today so far.`,
		};
	const then = new Map(base.days);
	let value = 0;
	for (const [day, n] of counts) value += Math.max(0, n - (then.get(day) ?? 0));
	const minutes = Math.round((now - base.ts) / MINUTE);
	const firing = value >= min;
	return {
		firing,
		value,
		memo: nextMemo,
		sentence: firing
			? `${batches(value)} refused in the last ${minutes} minutes, ${min} or more. The Setup page shows why.`
			: `${batches(value)} refused in the last ${minutes} minutes.`,
	};
}

async function newErrors(env: Env, id: string, now: number): Promise<Found> {
	const yesterday = addDays(iso(now), -1);
	const start = Date.parse(yesterday);
	// The busiest groups of the last 28 days, first seen yesterday.
	const groups = await errorGroups({ db: env.DB, id, f: filters(addDays(yesterday, -(ERROR_DAYS - 1)), yesterday) });
	const fresh = groups.filter((g) => g.first_ts >= start && g.first_ts < start + DAY);
	const [g] = fresh;
	if (!g) return { firing: false, value: 0, sentence: "No new errors yesterday." };
	const more = fresh.length > 1 ? ` and ${fresh.length - 1} more` : "";
	return {
		firing: true,
		value: fresh.length,
		sentence: `${plural(fresh.length, "new error")} yesterday: “${cut(g.message)}” (${plural(g.events, "event")}, ${plural(g.installs, "player")})${more}.`,
	};
}

async function regressed(env: Env, id: string, now: number): Promise<Found> {
	const today = iso(now);
	const back = await listErrors(
		{ db: env.DB, id, f: filters(addDays(today, -(ERROR_DAYS - 1)), today) },
		{ regressed: true },
	);
	const [g] = back;
	if (!g) return { firing: false, value: 0, sentence: "No resolved error has come back." };
	const more = back.length > 1 ? ` And ${back.length - 1} more.` : "";
	return {
		firing: true,
		value: back.length,
		sentence: `${plural(back.length, "resolved error")} came back: “${cut(g.message)}”${g.last_version ? ` in ${g.last_version}` : ""}.${more}`,
	};
}

async function answered(env: Env, id: string, now: number): Promise<Found> {
	const running = (await listExperiments(env.DB, id)).filter((e) => e.status === "running");
	if (!running.length) return { firing: false, value: 0, sentence: "No experiment is running." };
	const judged = await judgeExperiments(env.DB, id, running, await newInstallsPerDay(env.DB, id, now), now);
	const done = judged.filter((j) => ANSWERS.includes(j.verdict.state));
	const [first] = done;
	if (!first)
		return {
			firing: false,
			value: 0,
			sentence: `${plural(running.length, "running experiment")}, none with an answer yet.`,
		};
	const more =
		done.length > 1
			? ` ${plural(done.length - 1, "more experiment")} ${done.length === 2 ? "has" : "have"} one too.`
			: "";
	return {
		firing: true,
		value: done.length,
		sentence: `Experiment “${first.e.name}” has an answer: ${first.verdict.sentence}${more}`,
	};
}

// --- the routes: a game's alerts, for those who analyse it

type Row = {
	id: string;
	name: string;
	rule: string;
	channels: string;
	state: string;
	since: number | null;
	last_notified: number | null;
	muted_until: number | null;
	created_by: string;
	created_at: number;
	last_checked: number | null;
	last_value: number | null;
	last_sentence: string | null;
	memo: string | null;
};
const COLUMNS =
	"id, name, rule, channels, state, since, last_notified, muted_until, created_by, created_at, last_checked, last_value, last_sentence, memo";

// What the API shows of an alert: never its memo.
const shown = ({ memo: _memo, ...r }: Row) => ({
	...r,
	rule: JSON.parse(r.rule) as AlertRule,
	channels: JSON.parse(r.channels) as string[],
});

async function alertRow(c: RouteCtx): Promise<Row> {
	const row = await c.env.DB.prepare(`SELECT ${COLUMNS} FROM alerts WHERE project_id = ? AND id = ?`)
		.bind(c.params.game, c.params.alert)
		.first<Row>();
	if (!row) throw new HttpError(404, "No such alert.");
	return row;
}

/** The game's alerts, and the channels one can send to: their id, name and kind, never their address. */
export async function list(c: RouteCtx) {
	const alerts = await c.env.DB.prepare(`SELECT ${COLUMNS} FROM alerts WHERE project_id = ? ORDER BY created_at, id`)
		.bind(c.params.game)
		.all<Row>();
	const channels = await c.env.DB.prepare("SELECT id, name, kind FROM channels ORDER BY created_at, rowid").all<{
		id: string;
		name: string;
		kind: string;
	}>();
	return json({ alerts: alerts.results.map(shown), channels: channels.results });
}

// An alert as a request sends it, checked: its channels exist and its segment is one of the game's.
async function readAlert(c: RouteCtx) {
	const b = await body(c.req);
	const name = typeof b.name === "string" ? b.name.trim() : "";
	if (!name || name.length > MAX_NAME) throw bad(`Send name as text, up to ${MAX_NAME} characters.`);
	const rule = checkAlertRule(b.rule);
	const channels = await checkChannelIds(
		c.env.DB,
		b.channels,
		"An alert",
		`/games/${c.params.game}/alerts`,
		MAX_ALERT_CHANNELS,
	);
	if ("segment" in rule && rule.segment && !(await getSaved(c.env.DB, "segment", c.params.game, rule.segment)))
		throw bad(
			`No saved segment ${quoted(rule.segment)} in this game: GET /games/${c.params.game}/segments lists them.`,
		);
	return { name, rule, channels };
}

// Who an alert saved by this request belongs to: it is checked only while they can still analyse the game.
const owner = (c: RouteCtx) =>
	makerId(c, "Set up alerts while signed in: an alert reads what the member who set it up can see.");

const FAST_FULL = `A game has at most ${MAX_FAST_ALERTS} alerts checked every 5 minutes (quiet, refusals, thresholds over 1h). Delete one, or watch a 24h or 7d window, which is checked daily.`;
/** The condition that keeps a game's fast alerts within MAX_FAST_ALERTS, for an alert of cadence ?6 in game ?1, besides
 *  alert ?2 when it is one of them already. */
const FAST_ROOM = `(?6 <> 'fast' OR (SELECT COUNT(*) FROM alerts WHERE project_id = ?1 AND cadence = 'fast' AND id <> ?2) < ${MAX_FAST_ALERTS})`;

/** Adds an alert, at most MAX_ALERTS a game and MAX_FAST_ALERTS of them fast. */
export async function create(c: RouteCtx) {
	const by = owner(c);
	const { name, rule, channels } = await readAlert(c);
	const id = `al_${randomHex(8)}`;
	// The limits are checked in the insert itself, so two at once can't both take the last place.
	const { meta } = await c.env.DB.prepare(
		`INSERT INTO alerts (project_id, id, name, rule, channels, cadence, origin, created_by, created_at)
		SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 WHERE (SELECT COUNT(*) FROM alerts WHERE project_id = ?1) < ?10
			AND ${FAST_ROOM}`,
	)
		.bind(
			c.params.game,
			id,
			name,
			JSON.stringify(rule),
			JSON.stringify(channels),
			cadenceOf(rule),
			c.url.origin,
			by,
			Date.now(),
			MAX_ALERTS,
		)
		.run();
	if (!meta.changes) {
		if (cadenceOf(rule) === "fast" && !(await hasFastRoom(c, id))) throw new HttpError(409, FAST_FULL);
		throw new HttpError(409, `A game has at most ${MAX_ALERTS} alerts. Delete one to add another.`);
	}
	c.params.alert = id;
	return json({ id, alert: shown(await alertRow(c)) }, { status: 201 });
}

/** Changes an alert's name, rule and channels. A new rule starts again from ok, unchecked. It becomes the editor's.
 *  last_checked is the alert's place in its cadence's queue: it stays while the cadence does, and a new cadence starts
 *  at the back of that queue, so a change can't move it ahead of other games'. */
export async function update(c: RouteCtx) {
	const by = owner(c);
	const { name, rule, channels } = await readAlert(c);
	const { meta } = await c.env.DB.prepare(
		`UPDATE alerts SET name = ?3, channels = ?5, origin = ?7, created_by = ?8,
			state = CASE WHEN rule = ?4 THEN state ELSE 'ok' END, since = CASE WHEN rule = ?4 THEN since END,
			last_notified = CASE WHEN rule = ?4 THEN last_notified END, told = CASE WHEN rule = ?4 THEN told ELSE 'ok' END,
			last_value = CASE WHEN rule = ?4 THEN last_value END, last_sentence = CASE WHEN rule = ?4 THEN last_sentence END,
			memo = CASE WHEN rule = ?4 THEN memo END, rule = ?4,
			last_checked = CASE WHEN cadence = ?6 THEN last_checked ELSE ?9 END, cadence = ?6
		WHERE project_id = ?1 AND id = ?2 AND ${FAST_ROOM}`,
	)
		.bind(
			c.params.game,
			c.params.alert,
			name,
			JSON.stringify(rule),
			JSON.stringify(channels),
			cadenceOf(rule),
			c.url.origin,
			by,
			Date.now(),
		)
		.run();
	if (!meta.changes) {
		// Not changed: either there is no such alert, or there was no room for it as a fast one.
		const here = await c.env.DB.prepare("SELECT 1 AS here FROM alerts WHERE project_id = ? AND id = ?")
			.bind(c.params.game, c.params.alert)
			.first();
		throw here ? new HttpError(409, FAST_FULL) : new HttpError(404, "No such alert.");
	}
	return json({ alert: shown(await alertRow(c)) });
}

// Whether the game has room for another fast alert besides `id`: what a refused insert reads to say which limit it hit.
async function hasFastRoom(c: RouteCtx, id: string): Promise<boolean> {
	const row = await c.env.DB.prepare(
		"SELECT COUNT(*) AS n FROM alerts WHERE project_id = ? AND cadence = 'fast' AND id <> ?",
	)
		.bind(c.params.game, id)
		.first<{ n: number }>();
	return (row?.n ?? 0) < MAX_FAST_ALERTS;
}

/** Mutes an alert for `hours` (it is still checked, and tells no one), or unmutes it with 0. */
export async function mute(c: RouteCtx) {
	const { hours } = await body(c.req);
	const h = numberIn(hours, "hours", 0, 168, true);
	const until = h ? Date.now() + h * HOUR : null;
	const { meta } = await c.env.DB.prepare("UPDATE alerts SET muted_until = ? WHERE project_id = ? AND id = ?")
		.bind(until, c.params.game, c.params.alert)
		.run();
	if (!meta.changes) throw new HttpError(404, "No such alert.");
	return json({ muted_until: until });
}

export async function remove(c: RouteCtx) {
	const { meta } = await c.env.DB.prepare("DELETE FROM alerts WHERE project_id = ? AND id = ?")
		.bind(c.params.game, c.params.alert)
		.run();
	if (!meta.changes) throw new HttpError(404, "No such alert.");
	return json({ ok: true });
}

/** Checks one alert now and answers with what it saw. Changes nothing and sends nothing. */
export async function check(c: RouteCtx) {
	const row = await alertRow(c);
	const rule = checkAlertRule(JSON.parse(row.rule));
	const saved =
		"segment" in rule && rule.segment ? await getSaved(c.env.DB, "segment", c.params.game, rule.segment) : null;
	const { memo: _memo, ...seen } = await evaluate(c.env, c.params.game, rule, Date.now(), {
		segment: saved && { def: saved.def, name: saved.name },
		memo: row.memo,
		origin: c.url.origin,
	});
	return json(seen);
}
