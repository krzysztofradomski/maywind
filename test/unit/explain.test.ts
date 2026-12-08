// Experiment statistics and plain-language verdicts (src/explain.ts): sample size, days left, the verdict and the next step.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	compare,
	compareMeans,
	daysToSample,
	type ExperimentResults,
	explain,
	normalCdf,
	type Plan,
	sampleSize,
	srm,
	type Verdict,
	zQuantile,
} from "../../src/explain.ts";

type Row = ExperimentResults[number];
const count = (n: number, of: number) => ({ n, of });
// A variant's results: every count empty unless the test says otherwise.
const result = (variant: string, over: Partial<Row> = {}): Row => ({
	variant,
	weight: 1,
	installs: 0,
	d1: count(0, 0),
	d7: count(0, 0),
	goal: count(0, 0),
	payers: count(0, 0),
	error_free: count(0, 0),
	sessions_per_install: 0,
	revenue_per_install: 0,
	stages_per_install: 0,
	revenue: 0,
	revenue_sq: 0,
	completes: 0,
	completes_sq: 0,
	...over,
});
// Day 1 retention of `n` out of `of` installs, every one of them old enough to count, and clean sessions.
const d1 = (variant: string, n: number, of: number, over: Partial<Row> = {}) =>
	result(variant, { installs: of, d1: count(n, of), error_free: count(of * 3, of * 3), ...over });
const D1: Plan = { primary: "d1", mde: 0.1, auto: "off" };

// Every number anywhere in a verdict is finite or null, and no sentence prints NaN or Infinity.
function assertFinite(v: Verdict) {
	const numbers = (x: unknown): unknown[] =>
		x && typeof x === "object" ? Object.values(x).flatMap(numbers) : typeof x === "number" ? [x] : [];
	assert.ok(
		numbers(v).every((x) => Number.isFinite(x)),
		JSON.stringify(v),
	);
	assert.doesNotMatch(v.sentence, /NaN|Infinity|undefined|null/);
}

test("the normal CDF and its quantiles match the tables", () => {
	const near = (a: number, b: number, tol: number) => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);
	near(zQuantile(0.975), 1.959964, 1e-6);
	near(zQuantile(0.8), 0.841621, 1e-6);
	near(zQuantile(0.5), 0, 1e-9);
	near(zQuantile(0.001), -3.090232, 1e-6);
	near(zQuantile(0.9999), 3.719016, 1e-6);
	near(normalCdf(0), 0.5, 1e-9);
	near(normalCdf(1), 0.8413447, 1e-7);
	near(normalCdf(1.959964), 0.975, 1e-7);
	near(normalCdf(-3), 0.0013499, 1e-7);
	near(normalCdf(-6), 9.8659e-10, 1e-13);
	near(normalCdf(zQuantile(0.3)), 0.3, 1e-8);
});

// Pooled-variance two-proportion formula, z(.975) = 1.959964, z(.8) = 0.841621, rounded up: 0.40 -> 0.44 needs 2389.
test("sampleSize matches the textbook value", () => assert.equal(sampleSize(0.4, 0.1), 2389));

test("sampleSize has no answer for a baseline of 0 or 100%", () => {
	assert.equal(sampleSize(0, 0.1), Number.POSITIVE_INFINITY);
	assert.equal(sampleSize(1, 0.1), Number.POSITIVE_INFINITY);
	assert.ok(Number.isFinite(sampleSize(0.95, 0.1)), "a lift past 100% is capped at 100%");
});

test("daysToSample divides what is needed by the installs that join each day", () => {
	assert.equal(daysToSample(1000, 2, 100, 50), 40);
	assert.equal(daysToSample(1001, 2, 100, 50), 41);
	assert.equal(daysToSample(0, 2, 100, 50), 0);
	assert.equal(daysToSample(1000, 2, 0, 50), null);
	assert.equal(daysToSample(Number.POSITIVE_INFINITY, 2, 100, 50), null);
});

test("compare with zero conversions has no NaN", () => {
	const r = compare({ n: 0, of: 100 }, { n: 0, of: 100 });
	assert.ok(Object.values(r).every((x) => x === null || Number.isFinite(x)));
});

test("compare where the bigger variant has 0 conversions: no division by zero or NaN in lift, interval or p", () => {
	for (const [a, b] of [
		[count(0, 1000), count(3, 100)],
		[count(3, 100), count(0, 1000)],
		[count(0, 1000), count(0, 10)],
		[count(0, 0), count(3, 100)],
		[count(100, 100), count(100, 100)],
	]) {
		const r = compare(a, b);
		assert.ok(
			Object.values(r).every((x) => x === null || Number.isFinite(x)),
			`${JSON.stringify([a, b])}: ${JSON.stringify(r)}`,
		);
	}
	// A control with no conversions has no relative lift, but the test still tells the two apart.
	const fromZero = compare(count(0, 1000), count(10, 100));
	assert.equal(fromZero.lift, null);
	assert.ok(fromZero.p !== null && fromZero.p < 0.001);
	const toZero = compare(count(10, 100), count(0, 1000));
	assert.equal(toZero.lift, -1);
	assert.ok(toZero.p !== null && toZero.p < 0.001 && (toZero.chanceBetter ?? 1) < 0.01);
});

test("compare gives the lift, its 95% interval, p and the chance of being better", () => {
	const r = compare(count(800, 2000), count(960, 2000));
	assert.equal(Math.round(r.lift! * 1000), 200);
	assert.equal(Math.round(r.low! * 1000), 123);
	assert.equal(Math.round(r.high! * 1000), 277);
	assert.ok(r.p! < 1e-6);
	assert.ok(r.chanceBetter! > 0.999);
});

test("compareMeans is a two-sample z-test on the means", () => {
	// Means 1 and 1.5, variances 100/11 and 12.88 over 100 installs each.
	const r = compareMeans({ sum: 100, sq: 1000, of: 100 }, { sum: 150, sq: 1500, of: 100 });
	assert.equal(r.lift, 0.5);
	assert.ok(Math.abs(r.p! - 0.2861) < 1e-3, String(r.p));
	assert.ok(r.low! < 0 && r.high! > 1);
	const none = compareMeans({ sum: 0, sq: 0, of: 1 }, { sum: 5, sq: 25, of: 1 });
	assert.ok(Object.values(none).every((x) => x === null));
	const zero = compareMeans({ sum: 0, sq: 0, of: 100 }, { sum: 0, sq: 0, of: 1000 });
	assert.ok(Object.values(zero).every((x) => x === null || Number.isFinite(x)));
});

test("srm flags a 50/50 test that split 600/400", () => assert.equal(srm([600, 400], [1, 1]).mismatch, true));

test("srm is a chi-square test against the weights, with as many degrees of freedom as variants less one", () => {
	const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-4, `${a} is not ${b}`);
	near(srm([550, 450], [1, 1]).p, 0.001565); // chi-square 10, 1 degree
	assert.equal(srm([550, 450], [1, 1]).mismatch, false, "p < 0.001 only");
	near(srm([100, 100, 130], [1, 1, 1]).p, Math.exp(-60 / 11 / 2)); // chi-square 6/1.1, 2 degrees
	near(srm([130, 100, 100, 90], [1, 1, 1, 1]).p, 0.035574); // chi-square 60/7, 3 degrees
	assert.equal(srm([500, 250, 250], [2, 1, 1]).p, 1);
	assert.deepEqual(srm([0, 0], [1, 1]), { p: 1, mismatch: false });
});

test("explain names the winner and says roll it out", () => {
	const v = explain([d1("control", 800, 2000), d1("easier", 960, 2000)], D1, 100, 100);
	assert.equal(v.state, "winner");
	assert.equal(v.variant, "easier");
	assert.equal(v.action, "rollout");
	assert.equal(v.sentence, "“easier” raises Day 1 retention by 20% (between 12% and 28%). Roll it out.");
	assert.deepEqual(
		v.rows.map((r) => [r.variant, r.installs]),
		[
			["control", 2000],
			["easier", 2000],
		],
	);
	assert.equal(v.rows[0].primary.p, null, "the control is what the others are compared with");
	assert.ok(v.rows[1].primary.p! < 0.001);
	assertFinite(v);
});

test("explain names a loser and says stop", () => {
	const v = explain([d1("control", 960, 2000), d1("harder", 800, 2000)], D1, 100, 100);
	assert.deepEqual([v.state, v.variant, v.action], ["loser", "harder", "stop"]);
	assert.equal(
		v.sentence,
		"“harder” lowers Day 1 retention by 17% (between 10% and 23%). Stop the test and keep “control”.",
	);
});

test("explain refuses a winner that hurts error-free sessions", () => {
	const v = explain(
		[
			d1("control", 800, 2000, { error_free: count(9800, 10000) }),
			d1("easier", 960, 2000, { error_free: count(9600, 10000) }),
		],
		D1,
		100,
		100,
	);
	assert.deepEqual([v.state, v.variant, v.action], ["guardrail", "easier", "investigate"]);
	assert.equal(
		v.sentence,
		"“easier” raises Day 1 retention by 20%, but lowers Error-free sessions by 2% (between 2% and 3%). Find out why before rolling it out.",
	);
	assert.ok(v.rows[1].guardrails.error_free.p! < 0.05);
});

test("explain refuses a winner whose every session fails, where the rates leave no variance", () => {
	// 100% error-free against 0%: the unpooled standard error is 0, yet the direction is certain.
	const v = explain(
		[
			d1("control", 800, 2000, { error_free: count(2000, 2000) }),
			d1("easier", 960, 2000, { error_free: count(0, 2000) }),
		],
		D1,
		100,
		100,
	);
	assert.deepEqual([v.state, v.variant, v.action], ["guardrail", "easier", "investigate"]);
	assert.match(v.sentence, /lowers Error-free sessions by 100%/);
	assert.equal(compare(count(0, 100), count(100, 100)).chanceBetter, 1);
	assert.equal(compare(count(100, 100), count(0, 100)).chanceBetter, 0);
});

test("explain says how many days are left from new installs per day", () => {
	// 2389 per variant needed, 500 in each so far: 1889 more each. Half of 100 new installs a day join, split two
	// ways: 76 days, and one more for the last of them to reach day 1.
	const v = explain([d1("control", 200, 500), d1("easier", 205, 500)], D1, 100, 50);
	assert.deepEqual([v.state, v.action, v.days_left], ["collecting", "wait", 77]);
	assert.equal(
		v.sentence,
		"Still collecting: each variant needs about 2,389 installs to show a 10% change in Day 1 retention. About 77 more days.",
	);
	const none = explain([d1("control", 200, 500), d1("easier", 205, 500)], D1, 0, 50);
	assert.equal(none.days_left, null);
	assert.equal(
		none.sentence,
		"Still collecting: each variant needs about 2,389 installs to show a 10% change in Day 1 retention.",
	);
});

test("a test stopped before its answer was clear says so, and asks for nothing", () => {
	const v = explain([d1("control", 200, 500), d1("easier", 205, 500)], D1, 100, 50, null, true);
	assert.deepEqual([v.state, v.action, v.days_left], ["collecting", "none", null]);
	assert.equal(
		v.sentence,
		"Stopped before the answer was clear: each variant needs about 2,389 installs to show a 10% change in Day 1 retention.",
	);
	const few = explain([d1("control", 0, 20), d1("easier", 20, 20)], D1, 10, 100, null, true);
	assert.equal(
		few.sentence,
		"Stopped before the answer was clear: each variant needs at least 30 installs before any verdict.",
	);
	// Enough installs, but a change of the planned size isn't ruled out.
	const close = explain([d1("control", 960, 2400), d1("easier", 1010, 2400)], D1, 100, 100, null, true);
	assert.deepEqual([close.state, close.action], ["collecting", "none"]);
	assert.equal(
		close.sentence,
		"Stopped before the answer was clear: no clear difference in Day 1 retention, but a 10% change isn't ruled out.",
	);
	// A clear answer stays what it is once the test stops.
	const won = explain([d1("control", 800, 2000), d1("easier", 960, 2000)], D1, 100, 100, null, true);
	assert.deepEqual([won.state, won.action], ["winner", "rollout"]);
});

test("explain waits for 30 installs per variant whatever the numbers say", () => {
	const v = explain([d1("control", 0, 20), d1("easier", 20, 20)], D1, 10, 100);
	assert.deepEqual([v.state, v.action], ["collecting", "wait"]);
	assert.match(v.sentence, /at least 30 installs/);
	assertFinite(v);
});

test("explain calls a broken split before anything else", () => {
	const v = explain([d1("control", 240, 600), d1("easier", 400, 400)], D1, 100, 100);
	assert.deepEqual([v.state, v.action, v.variant], ["broken_split", "investigate", null]);
	assert.equal(
		v.sentence,
		"The split is off: “control” got 600 installs and “easier” 400, which the weights don't explain. Check how the game assigns variants before trusting any result.",
	);
});

test("explain says there is no difference once the sample is in and the interval is inside the MDE", () => {
	const v = explain([d1("control", 8000, 20000), d1("easier", 8010, 20000)], D1, 100, 100);
	assert.deepEqual([v.state, v.action, v.variant], ["no_difference", "stop", null]);
	assert.equal(v.sentence, "No variant changes Day 1 retention by 10% or more. Stop the test and keep “control”.");
});

test("explain where the bigger variant has 0 conversions prints no NaN or Infinity", () => {
	for (const rows of [
		[d1("control", 0, 2000), d1("easier", 0, 200)],
		[d1("control", 0, 5000), d1("easier", 30, 5000)],
		[d1("control", 30, 5000), d1("easier", 0, 5000)],
		[result("control"), result("easier")],
	]) {
		const v = explain(rows, D1, 100, 100);
		assertFinite(v);
	}
	const fromZero = explain([d1("control", 0, 5000), d1("easier", 30, 5000)], D1, 100, 100);
	assert.deepEqual([fromZero.state, fromZero.variant], ["winner", "easier"]);
	assert.equal(fromZero.sentence, "“easier” raises Day 1 retention from 0% to 1%. Roll it out.");
});

test("explain compares means for revenue and stages per install, and names a goal", () => {
	const money = (variant: string, sum: number, sq: number) =>
		result(variant, { installs: 4000, revenue: sum, revenue_sq: sq, error_free: count(100, 100) });
	const v = explain(
		[money("control", 4000, 40000), money("pricier", 6000, 60000)],
		{ primary: "revenue_per_install", mde: 0.1, auto: "off" },
		100,
		100,
	);
	assert.deepEqual([v.state, v.variant], ["winner", "pricier"]);
	assert.match(v.sentence, /^“pricier” raises Revenue per install by 50% \(between \d+% and \d+%\)\. Roll it out\.$/);
	const stages = (variant: string, sum: number) =>
		result(variant, { installs: 400, completes: sum, completes_sq: sum * 30, error_free: count(100, 100) });
	const s = explain(
		[stages("control", 1000), stages("longer", 1010)],
		{ primary: "stages_per_install", mde: 0.1, auto: "off" },
		10,
		100,
	);
	assert.equal(s.state, "collecting");
	assert.match(s.sentence, /Stages completed per install/);
	const goal = (variant: string, n: number) =>
		result(variant, { installs: 3000, goal: count(n, 3000), error_free: count(100, 100) });
	const g = explain([goal("a", 300), goal("b", 450)], { primary: "goal", mde: 0.1, auto: "off" }, 10, 100, "shop:buy");
	assert.match(g.sentence, /^“b” raises “shop:buy” by 50%/);
});

// The guardrails are checked on the variant that would be rolled out, not on the one with the highest raw value.
// Weights 2:1:2; "a" is highest but not significant (p = 0.069), "b" is significant (p = 0.045) but costs error-free
// sessions (97% against 99%).
test("explain checks the guardrails of the winner it names, not of the highest variant", () => {
	const goal = (variant: string, weight: number, n: number, of: number, clean: number, sessions: number) =>
		result(variant, { weight, installs: of, goal: count(n, of), error_free: count(clean, sessions) });
	const GOAL: Plan = { primary: "goal", mde: 0.1, auto: "off" };
	const v = explain(
		[
			goal("control", 2, 2400, 6000, 9900, 10000),
			goal("a", 1, 1260, 3000, 4950, 5000),
			goal("b", 2, 2508, 6000, 9700, 10000),
		],
		GOAL,
		100,
		100,
		"win",
	);
	assert.ok(v.rows[1].primary.p! > 0.05 && v.rows[2].primary.p! < 0.05, "a isn't significant, b is");
	assert.deepEqual([v.state, v.variant, v.action], ["guardrail", "b", "investigate"]);
	assert.match(v.sentence, /^“b” raises “win” by 4%, but lowers Error-free sessions by 2%/);

	// A clean significant winner is named over a higher one that hurts a guardrail.
	const clean = explain(
		[
			goal("control", 2, 2400, 6000, 9900, 10000),
			goal("a", 1, 1320, 3000, 4850, 5000),
			goal("b", 2, 2508, 6000, 9900, 10000),
		],
		GOAL,
		100,
		100,
		"win",
	);
	assert.deepEqual([clean.state, clean.variant, clean.action], ["winner", "b", "rollout"]);
});

// Before the planned sample is in, only a variant whose own p is below 0.001 is called: one decisive variant doesn't
// let the others be judged at 0.05. 2,389 installs each are planned; 500 are in.
test("explain calls only the decisive variant before the planned sample is in", () => {
	const v = explain([d1("control", 200, 500), d1("a", 130, 500), d1("b", 232, 500)], D1, 100, 100);
	assert.ok(v.rows[1].primary.p! < 1e-5, "a loses decisively");
	assert.ok(v.rows[2].primary.p! > 0.001 && v.rows[2].primary.p! < 0.05, "b wins at 0.05 only");
	assert.notEqual(v.state, "winner");
	assert.deepEqual([v.state, v.variant, v.action], ["loser", "a", "stop"]);
});

test("explain shows a per-install average as a number, not a percentage", () => {
	const money = (variant: string, sum: number, sq: number) =>
		result(variant, { installs: 1000, revenue: sum, revenue_sq: sq, error_free: count(100, 100) });
	const v = explain(
		[money("control", 0, 0), money("pricier", 1500, 4500)],
		{ primary: "revenue_per_install", mde: 0.1, auto: "off" },
		100,
		100,
	);
	assert.deepEqual([v.state, v.variant], ["winner", "pricier"]);
	assert.equal(v.sentence, "“pricier” raises Revenue per install from 0.00 to 1.50. Roll it out.");
	const stages = (variant: string, sum: number, sq: number) =>
		result(variant, { installs: 1000, completes: sum, completes_sq: sq, error_free: count(100, 100) });
	const s = explain(
		[stages("control", 0, 0), stages("longer", 2500, 9000)],
		{ primary: "stages_per_install", mde: 0.1, auto: "off" },
		100,
		100,
	);
	assert.equal(s.sentence, "“longer” raises Stages completed per install from 0 to 2.5. Roll it out.");
});
