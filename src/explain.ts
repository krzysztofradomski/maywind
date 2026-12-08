// Experiment statistics and plain-language verdicts: how many installs a test needs, how many days that takes, whether a
// variant won, lost or hurt a guardrail, and what to do next. No stats library: the normal approximation is enough at
// the sample sizes a verdict waits for, and the few functions it needs are written out here.

import { METRIC } from "./catalogue.ts";

/** The metrics a test can be judged on. */
export const PRIMARIES = ["goal", "d1", "d7", "payers", "revenue_per_install", "stages_per_install"] as const;
type Primary = (typeof PRIMARIES)[number];
/** What a test is for: the metric it is judged on, the smallest relative change worth finding (0.1 = 10%), and what
 *  may happen on its own once the answer is clear. */
export type Plan = { primary: Primary; mde: number; auto: "off" | "stop" | "rollout" };
type Count = { n: number; of: number };
/** What experimentResults (src/metrics.ts) answers: one row per variant, in the experiment's order, so the first row is
 *  the control. Written out here rather than derived from it, so the admin can read these types without the Worker's.
 *  `error_free` counts sessions; the sums and sums of squares are per install, for the tests on means. */
export type ExperimentResults = {
	variant: string;
	weight: number;
	installs: number;
	d1: Count;
	d7: Count;
	goal: Count;
	payers: Count;
	error_free: Count;
	sessions_per_install: number;
	revenue_per_install: number;
	stages_per_install: number;
	revenue: number;
	revenue_sq: number;
	completes: number;
	completes_sq: number;
}[];
type Sums = { sum: number; sq: number; of: number };
export type Comparison = {
	/** The variant's change relative to the control (0.12 = 12% more), null when the control's value is 0. */
	lift: number | null;
	/** The 95% interval of that lift. */
	low: number | null;
	high: number | null;
	/** Two-sided p-value of "no difference". */
	p: number | null;
	/** The chance the variant is better than the control. */
	chanceBetter: number | null;
};
export type Verdict = {
	state: "collecting" | "broken_split" | "winner" | "loser" | "no_difference" | "guardrail";
	/** The winner or loser named. */
	variant: string | null;
	sentence: string;
	/** "none" when a test stopped before its answer was clear: there is nothing left to wait for. */
	action: "wait" | "rollout" | "stop" | "investigate" | "none";
	days_left: number | null;
	rows: {
		variant: string;
		installs: number;
		primary: Comparison;
		guardrails: { d1: Comparison; error_free: Comparison };
	}[];
};

const ALPHA = 0.05; // two-sided
const POWER = 0.8;
const MIN_INSTALLS = 30; // per variant, before any verdict
const EARLY_P = 0.001; // decisive before the planned sample is in
const SRM_P = 0.001;

/** The plan a test is judged by until it has one of its own: its goal if it names one, else day 1 retention. */
export const defaultPlan = (goal: string | null): Plan => ({ primary: goal ? "goal" : "d1", mde: 0.1, auto: "off" });

// --- the normal distribution

// Hart's algorithm 5666 as West (2005) writes it: the normal tail to double precision, far tails included.
const HART_P = [
	0.0352624965998911, 0.700383064443688, 6.37396220353165, 33.912866078383, 112.079291497871, 221.213596169931,
	220.206867912376,
];
const HART_Q = [
	0.0883883476483184, 1.75566716318264, 16.064177579207, 86.7807322029461, 296.564248779674, 637.333633378831,
	793.826512519948, 440.413735824752,
];
const poly = (c: number[], x: number) => c.reduce((acc, k) => acc * x + k, 0);

// P(Z ≤ -|z|).
function lowerTail(z: number): number {
	const x = Math.abs(z);
	if (x > 37) return 0;
	const e = Math.exp((-x * x) / 2);
	if (x < 7.07106781186547) return (e * poly(HART_P, x)) / poly(HART_Q, x);
	return e / (x + 1 / (x + 2 / (x + 3 / (x + 4 / (x + 0.65))))) / 2.506628274631;
}

/** P(Z ≤ z) for a standard normal Z. */
export const normalCdf = (z: number): number => (z > 0 ? 1 - lowerTail(z) : lowerTail(z));

const pdf = (z: number) => Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);

// Acklam's rational approximation, relative error below 1.2e-9.
const QA = [
	-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239,
];
const QB = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
const QC = [
	-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968,
	2.938163982698783,
];
const QD = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
/** The z with P(Z ≤ z) = p, for 0 < p < 1. */
export function zQuantile(p: number): number {
	if (p < 0.02425) {
		const q = Math.sqrt(-2 * Math.log(p));
		return poly(QC, q) / (poly(QD, q) * q + 1);
	}
	if (p > 1 - 0.02425) return -zQuantile(1 - p);
	const q = p - 0.5;
	const r = q * q;
	return (poly(QA, r) * q) / (poly(QB, r) * r + 1);
}

const Z_ALPHA = zQuantile(1 - ALPHA / 2);
const Z_POWER = zQuantile(POWER);
const twoSided = (z: number) => 2 * normalCdf(-Math.abs(z));

// P(X ≥ x) for chi-square with df degrees of freedom, in closed form: a finite sum for even df, and the normal tail plus
// a finite sum for odd df.
function chiSquareTail(x: number, df: number): number {
	if (x <= 0) return 1;
	if (df % 2 === 0) {
		let term = 1,
			sum = 1;
		for (let i = 1; i < df / 2; i++) {
			term *= x / 2 / i;
			sum += term;
		}
		return Math.min(1, Math.exp(-x / 2) * sum);
	}
	const s = Math.sqrt(x);
	let term = s,
		sum = 0;
	for (let i = 1; i <= (df - 1) / 2; i++) {
		sum += term;
		term *= x / (2 * i + 1);
	}
	return Math.min(1, 2 * normalCdf(-s) + 2 * pdf(s) * sum);
}

// --- sample size and time

/** Installs each variant needs to find a relative change of `mde` from a `baseline` rate (two proportions, pooled
 *  variance, alpha 0.05 two-sided, power 0.8). Infinity when the baseline is 0 or 100%: no change can be planned for. */
export function sampleSize(baseline: number, mde: number): number {
	const p1 = baseline,
		p2 = Math.min(1, baseline * (1 + mde));
	if (!(p1 > 0 && p1 < 1 && mde > 0)) return Number.POSITIVE_INFINITY;
	const pooled = (p1 + p2) / 2;
	const n =
		(Z_ALPHA * Math.sqrt(2 * pooled * (1 - pooled)) + Z_POWER * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2 /
		(p2 - p1) ** 2;
	return Math.ceil(n);
}

// The same for a mean (revenue or stages per install), from the control's mean and standard deviation.
function sampleSizeMean(mean: number, sd: number, mde: number): number {
	if (!(mean > 0 && mde > 0)) return Number.POSITIVE_INFINITY;
	return Math.ceil((2 * (Z_ALPHA + Z_POWER) ** 2 * sd * sd) / (mean * mde) ** 2);
}

/** Days until each variant has `perVariant` more installs, when `traffic` percent of `newInstallsPerDay` join the test
 *  and are split `variants` ways (a variant with a weight of w out of W gets 1 in W/w: pass W/w for uneven weights).
 *  Null when nobody is joining or the number needed is unknown. */
export function daysToSample(
	perVariant: number,
	variants: number,
	newInstallsPerDay: number,
	traffic: number,
): number | null {
	const joining = (newInstallsPerDay * traffic) / 100;
	if (!(joining > 0) || !Number.isFinite(perVariant) || !(perVariant >= 0)) return null;
	return Math.ceil((perVariant * variants) / joining);
}

// --- comparisons

const NONE: Comparison = { lift: null, low: null, high: null, p: null, chanceBetter: null };

// The shared tail of both tests: the difference, its standard error unpooled (for the interval and the chance of being
// better) and the standard error the p-value uses. Two rates of 0% and 100% leave no unpooled variance, but the
// direction is then certain: without it a variant failing every session would pass the guardrail.
function judge(base: number, diff: number, se: number, seTest: number): Comparison {
	return {
		lift: base > 0 ? diff / base : null,
		low: base > 0 && se > 0 ? (diff - Z_ALPHA * se) / base : null,
		high: base > 0 && se > 0 ? (diff + Z_ALPHA * se) / base : null,
		p: seTest > 0 ? twoSided(diff / seTest) : null,
		chanceBetter: se > 0 ? normalCdf(diff / se) : diff !== 0 ? Number(diff > 0) : null,
	};
}

/** A variant's rate against the control's: a two-proportion z-test (pooled for p, unpooled for the interval). */
export function compare(control: Count, v: Count): Comparison {
	if (!(control.of > 0 && v.of > 0)) return NONE;
	const p1 = control.n / control.of,
		p2 = v.n / v.of;
	const pooled = (control.n + v.n) / (control.of + v.of);
	return judge(
		p1,
		p2 - p1,
		Math.sqrt((p1 * (1 - p1)) / control.of + (p2 * (1 - p2)) / v.of),
		Math.sqrt(pooled * (1 - pooled) * (1 / control.of + 1 / v.of)),
	);
}

const variance = (s: Sums) => Math.max(0, (s.sq - (s.sum * s.sum) / s.of) / (s.of - 1));

/** A variant's mean against the control's, from each one's sum and sum of squares: a two-sample z-test (Welch's
 *  standard error). ponytail: revenue is heavy-tailed, so a few whales widen the interval rather than being trimmed. */
export function compareMeans(control: Sums, v: Sums): Comparison {
	if (!(control.of > 1 && v.of > 1)) return NONE;
	const m1 = control.sum / control.of,
		m2 = v.sum / v.of;
	const se = Math.sqrt(variance(control) / control.of + variance(v) / v.of);
	return judge(m1, m2 - m1, se, se);
}

/** Sample ratio mismatch: a chi-square test of the installs each variant got against the split its weights ask for. */
export function srm(counts: number[], weights: number[]): { p: number; mismatch: boolean } {
	const total = counts.reduce((a, b) => a + b, 0),
		w = weights.reduce((a, b) => a + b, 0);
	if (!(total > 0 && w > 0) || counts.length < 2) return { p: 1, mismatch: false };
	const chi = counts.reduce((acc, n, i) => {
		const expected = (total * weights[i]) / w;
		return expected > 0 ? acc + (n - expected) ** 2 / expected : acc;
	}, 0);
	const p = chiSquareTail(chi, counts.length - 1);
	return { p, mismatch: p < SRM_P };
}

// --- the verdict

type Row = ExperimentResults[number];
// How each primary metric is read from a variant's row: a rate (n out of of) or a mean (a sum and its squares).
const COUNTS = {
	goal: (r: Row) => r.goal,
	d1: (r: Row) => r.d1,
	d7: (r: Row) => r.d7,
	payers: (r: Row) => r.payers,
};
const SUMS = {
	revenue_per_install: (r: Row): Sums => ({ sum: r.revenue, sq: r.revenue_sq, of: r.installs }),
	stages_per_install: (r: Row): Sums => ({ sum: r.completes, sq: r.completes_sq, of: r.installs }),
};

function title(primary: Primary, goal: string | null): string {
	switch (primary) {
		case "goal":
			return goal ? `“${goal}”` : "the goal";
		case "d1":
		case "d7":
			return METRIC[primary].title;
		case "payers":
			return METRIC.paying_installs.title;
		case "revenue_per_install":
			return `${METRIC.revenue.title} per install`;
		case "stages_per_install":
			return `${METRIC.stage_completes.title} per install`;
	}
}

const whole = (n: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(n);
const decimal = (n: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(n);
// A share as a whole percentage, never "-0%".
const pct = (x: number) => `${Math.round(Math.abs(x) * 100) + 0}%`;
const name = (v: string) => `“${v}”`;
const and = (parts: string[]) =>
	parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
const up = (c: Comparison) => (c.chanceBetter ?? 0.5) > 0.5;
const better = (c: Comparison, alpha = ALPHA) => c.p !== null && c.p < alpha && up(c);
const worse = (c: Comparison, alpha = ALPHA) => c.p !== null && c.p < alpha && (c.chanceBetter ?? 0.5) < 0.5;

// "raises Day 1 retention by 20% (between 12% and 28%)"; with a control at 0, "raises Day 1 retention from 0% to 1%".
function change(c: Comparison, metric: string, from: string | null, to: string | null, interval = true): string {
	const verb = up(c) ? "raises" : "lowers";
	if (c.lift === null) return from && to ? `${verb} ${metric} from ${from} to ${to}` : `${verb} ${metric}`;
	const bounds = [c.low, c.high].filter((x) => x !== null).map((x) => Math.round(Math.abs(x) * 100));
	const range = interval && bounds.length === 2 ? ` (between ${bounds.sort((a, b) => a - b).join("% and ")}%)` : "";
	return `${verb} ${metric} by ${pct(c.lift)}${range}`;
}

/** The verdict on an experiment's results, under its plan, with the next step and how many days are left. The rules,
 *  in order: a broken split; too few installs (fewer than 30, or than planned with no p < 0.001); a winner, the best
 *  significant variant whose guardrails hold (a guardrail verdict when every significant one hurts one); with no
 *  winner, a guardrail the best variant hurts; a loser; no difference once the planned sample is in and the interval
 *  lies within ±mde; else still collecting. Winners and losers are called at p < 0.05 once the planned sample is in,
 *  and before it only on their own p < 0.001. `goal` names the experiment's goal event in sentences. A `stopped` test that
 *  was still collecting says it stopped before the answer was clear, and asks for nothing.
 *  ponytail: each variant is tested against the control at 0.05 with no correction for several variants, which the
 *  six-variant cap keeps modest. */
export function explain(
	results: ExperimentResults,
	plan: Plan,
	newInstallsPerDay: number,
	traffic: number,
	goal: string | null = null,
	stopped = false,
): Verdict {
	const p = plan.primary;
	const sums = p === "revenue_per_install" || p === "stages_per_install" ? SUMS[p] : null;
	const counts = p === "revenue_per_install" || p === "stages_per_install" ? null : COUNTS[p];
	const metric = title(p, goal);
	// The variant's value on the primary metric, and how many installs it is measured over.
	const measure = (r: Row): Count => {
		if (!sums) return counts!(r);
		const s = sums(r);
		return { n: s.sum, of: s.of };
	};
	const value = (r: Row) => {
		const m = measure(r);
		return m.of ? m.n / m.of : 0;
	};
	// A rate as a percentage; a per-install average as a number (revenue to the cent).
	const shown = (r: Row) =>
		p === "revenue_per_install" ? value(r).toFixed(2) : sums ? decimal(value(r)) : pct(value(r));

	const [control, ...others] = results;
	const rows: Verdict["rows"] = results.map((r, i) => ({
		variant: r.variant,
		installs: r.installs,
		primary: i === 0 ? NONE : sums ? compareMeans(sums(control), sums(r)) : compare(counts!(control), counts!(r)),
		guardrails: {
			d1: i === 0 ? NONE : compare(control.d1, r.d1),
			error_free: i === 0 ? NONE : compare(control.error_free, r.error_free),
		},
	}));
	const verdict = (
		state: Verdict["state"],
		action: Verdict["action"],
		sentence: string,
		variant: string | null = null,
		days_left: number | null = null,
	): Verdict => ({ state, variant, sentence, action, days_left, rows });
	// Still collecting: a running test waits (`more` says for how long), a stopped one never will.
	const collecting = (detail: string, more = "", days: number | null = null) =>
		stopped
			? verdict("collecting", "none", `Stopped before the answer was clear: ${detail}`)
			: verdict("collecting", "wait", `Still collecting: ${detail}${more}`, null, days);
	if (!control || !others.length)
		return verdict("collecting", stopped ? "none" : "wait", "A test needs at least two variants to compare.");

	// The installs each variant needs, from the control's baseline: never fewer than 30. Null when the control has no
	// value yet to measure a change from.
	let planned = Number.POSITIVE_INFINITY;
	if (sums) {
		const s = sums(control);
		if (s.of > 1) planned = sampleSizeMean(s.sum / s.of, Math.sqrt(variance(s)), plan.mde);
	} else if (measure(control).of > 0) planned = sampleSize(value(control), plan.mde);
	const needed = Number.isFinite(planned) ? Math.max(MIN_INSTALLS, planned) : null;

	// 1. The split
	const split = srm(
		results.map((r) => r.installs),
		results.map((r) => r.weight),
	);
	if (split.mismatch) {
		const [first, ...rest] = results;
		const got = and([
			`${name(first.variant)} got ${whole(first.installs)} installs`,
			...rest.map((r) => `${name(r.variant)} ${whole(r.installs)}`),
		]);
		return verdict(
			"broken_split",
			"investigate",
			`The split is off: ${got}, which the weights don't explain. Check how the game assigns variants before trusting any result.`,
		);
	}

	// 2. Enough installs? Day 1 and day 7 count an install only once it is that old, so their wait adds those days.
	const fewest = Math.min(...results.map((r) => measure(r).of));
	const reached = needed !== null && fewest >= needed;
	const decisive = rows.some((r) => r.primary.p !== null && r.primary.p < EARLY_P);
	if (fewest < MIN_INSTALLS || (!reached && !decisive)) {
		const lag = p === "d1" ? 1 : p === "d7" ? 7 : 0;
		const weights = results.reduce((a, r) => a + r.weight, 0);
		const each = results.map((r) =>
			daysToSample(Math.max(0, (needed ?? 0) - measure(r).of), weights / r.weight, newInstallsPerDay, traffic),
		);
		const most = needed === null || each.includes(null) ? null : Math.max(...each.map(Number));
		const days = most === null ? null : most > 0 ? most + lag : 0;
		const need =
			needed !== null
				? `each variant needs about ${whole(needed)} installs to show a ${pct(plan.mde)} change in ${metric}.`
				: fewest < MIN_INSTALLS
					? `each variant needs at least ${MIN_INSTALLS} installs before any verdict.`
					: `${name(control.variant)} has no ${metric} yet to measure a change from.`;
		const left = days ? ` About ${whole(days)} more ${days === 1 ? "day" : "days"}.` : "";
		return collecting(need, left, days);
	}

	// Before the planned sample is in, a variant is called a winner or a loser only on its own p < 0.001: one decisive
	// variant doesn't let the others be judged at 0.05.
	const alpha = reached ? ALPHA : EARLY_P;
	// The guardrail a variant hurts, if any: it must not cost players on day 1 or stability.
	const hurts = (r: Row) => {
		const row = rows[results.indexOf(r)];
		const guards = [
			[row.guardrails.d1, METRIC.d1.title],
			[row.guardrails.error_free, METRIC.error_free_sessions.title],
		] as const;
		return guards.find(([c]) => worse(c));
	};
	const guardrail = (r: Row, hurt: NonNullable<ReturnType<typeof hurts>>) => {
		const c = rows[results.indexOf(r)].primary;
		const lead = c.lift === null ? `does best on ${metric}` : change(c, metric, null, null, false);
		return verdict(
			"guardrail",
			"investigate",
			`${name(r.variant)} ${lead}, but ${change(hurt[0], hurt[1], null, null)}. Find out why before rolling it out.`,
			r.variant,
		);
	};

	// 3. A winner: the best significant variant whose guardrails hold. If every one hurts a guardrail, the best of them
	// is reported as a guardrail, not a win.
	const winners = others.filter((_, i) => better(rows[i + 1].primary, alpha)).sort((a, b) => value(b) - value(a));
	if (winners.length) {
		const w = winners.find((r) => !hurts(r));
		if (!w) return guardrail(winners[0], hurts(winners[0])!);
		const c = rows[results.indexOf(w)].primary;
		return verdict(
			"winner",
			"rollout",
			`${name(w.variant)} ${change(c, metric, shown(control), shown(w))}. Roll it out.`,
			w.variant,
		);
	}

	// 4. No winner, but the best variant on the primary metric hurts a guardrail: worth a look before anything stops.
	const best = results.reduce((a, r) => (value(r) > value(a) ? r : a));
	const hurt = best !== control ? hurts(best) : undefined;
	if (hurt) return guardrail(best, hurt);

	// 5. A loser
	const losers = others.filter((_, i) => worse(rows[i + 1].primary, alpha));
	if (losers.length) {
		const l = losers.reduce((a, r) => (value(r) < value(a) ? r : a));
		const c = rows[results.indexOf(l)].primary;
		return verdict(
			"loser",
			"stop",
			`${name(l.variant)} ${change(c, metric, shown(control), shown(l))}. Stop the test and keep ${name(control.variant)}.`,
			l.variant,
		);
	}

	// 6. No difference worth having
	const inside = (c: Comparison) => c.low !== null && c.high !== null && c.low > -plan.mde && c.high < plan.mde;
	if (reached && rows.slice(1).every((r) => inside(r.primary)))
		return verdict(
			"no_difference",
			"stop",
			`No variant changes ${metric} by ${pct(plan.mde)} or more. Stop the test and keep ${name(control.variant)}.`,
		);

	// 7. Enough installs for the plan, but the answer sits too close to the smallest change worth finding.
	return collecting(
		`no clear difference in ${metric}${stopped ? "" : " yet"}, but a ${pct(plan.mde)} change isn't ruled out.`,
		" Keep it running.",
	);
}
