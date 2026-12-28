// Exchange rates (src/fx.ts and src/jobs/fx.ts): the ECB's daily reference rates, read from its published XML,
// stored per day, and the conversion revenue uses when a reporting currency is set. The network is always faked: the
// ECB's answers are the fixtures in test/fixtures, in the format it publishes.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, type TestContext, test } from "node:test";
import { putSetting } from "../../src/db.ts";
import {
	CURRENCY_SETTING,
	converter,
	ECB_90_DAYS,
	ECB_CURRENCIES,
	ECB_DAILY,
	FX_HISTORY,
	loadRates,
	parseEcb,
	refreshRates,
	storeRates,
} from "../../src/fx.ts";
import { FX_AT, FX_BUDGET } from "../../src/jobs/fx.ts";
import { due, JOBS, runDue } from "../../src/jobs.ts";
import { countingQueries, countingStatements, env, useWorker } from "../worker.ts";

useWorker();

const DAILY = readFileSync("test/fixtures/ecb-daily.xml", "utf8");
const HISTORY = readFileSync("test/fixtures/ecb-hist-90d.xml", "utf8");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** The ECB, faked: each request is recorded, and answered with the fixture its address asks for. */
function ecb(t: TestContext, status = 200) {
	const calls: { url: string; init: RequestInit }[] = [];
	const fake = mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
		const url = input instanceof Request ? input.url : input.toString();
		calls.push({ url, init });
		if (status !== 200) return new Response("<html>Service Unavailable</html>", { status });
		return new Response(url === ECB_90_DAYS ? HISTORY : DAILY, { headers: { "content-type": "text/xml" } });
	});
	t.after(() => fake.mock.restore());
	return calls;
}

async function clearRates(t: TestContext) {
	const clear = async () => {
		await env.DB.prepare("DELETE FROM fx_rates").run();
		await putSetting(env.DB, CURRENCY_SETTING, null);
		await putSetting(env.DB, FX_HISTORY, null);
	};
	await clear();
	t.after(clear);
}

test("parseEcb reads a sample day", () => {
	const days = parseEcb(DAILY);
	assert.equal(days.length, 1);
	assert.equal(days[0].day, "2026-12-04");
	assert.equal(Object.keys(days[0].rates).length, 29);
	assert.equal(days[0].rates.USD, 1.1645);
	assert.equal(days[0].rates.GBP, 0.8731);
	assert.equal(days[0].rates.IDR, 19412.53);
	assert.equal(days[0].rates.EUR, undefined, "the euro is the base: 1, never stored");
	// Every currency the ECB published that day is one Maywind offers as a reporting currency.
	for (const code of Object.keys(days[0].rates)) assert.ok(ECB_CURRENCIES.includes(code), code);
});

test("parseEcb reads the 90-day history newest first, either quote, and nothing from anything else", () => {
	assert.deepEqual(
		parseEcb(HISTORY).map((d) => [d.day, d.rates.USD]),
		[
			["2026-11-30", 1],
			["2026-11-27", 1.25],
			["2026-11-26", 1.04],
		],
	);
	assert.deepEqual(parseEcb(`<Cube time="2026-01-02"><Cube currency="USD" rate="1.03"/></Cube>`), [
		{ day: "2026-01-02", rates: { USD: 1.03 } },
	]);
	assert.deepEqual(parseEcb("<html>Service Unavailable</html>"), []);
	// A rate that isn't a positive number is left out, never stored as 0.
	assert.deepEqual(
		parseEcb(`<Cube time='2026-01-02'><Cube currency='USD' rate='0'/><Cube currency='GBP' rate='0.8'/></Cube>`),
		[{ day: "2026-01-02", rates: { GBP: 0.8 } }],
	);
});

test("storeRates writes every day's rates in one statement, and storing again updates them", async (t) => {
	await clearRates(t);
	const counted = countingStatements();
	assert.equal(await storeRates(counted.env.DB, parseEcb(HISTORY)), 12);
	assert.equal(counted.count(), 1, counted.sql.join("\n"));
	assert.equal(await storeRates(env.DB, [{ day: "2026-11-30", rates: { USD: 1.01 } }]), 1);
	const usd = await env.DB.prepare("SELECT day, per_eur FROM fx_rates WHERE currency = 'USD' ORDER BY day").all();
	assert.deepEqual(usd.results, [
		{ day: "2026-11-26", per_eur: 1.04 },
		{ day: "2026-11-27", per_eur: 1.25 },
		{ day: "2026-11-30", per_eur: 1.01 },
	]);
	assert.equal(await storeRates(env.DB, []), 0);
});

test("a weekend uses Friday's rate", async (t) => {
	await clearRates(t);
	await storeRates(env.DB, parseEcb(HISTORY));
	// The range's rates, and the latest one before it, so its first days have a rate too.
	const rows = await loadRates(env.DB, "2026-11-28", "2026-11-30");
	assert.deepEqual(
		rows.filter((r) => r.currency === "USD").map((r) => r.day),
		["2026-11-27", "2026-11-30"],
	);
	const toEur = converter(rows, "EUR");
	assert.equal(toEur.factor("USD", "2026-11-27"), 1 / 1.25);
	assert.equal(toEur.factor("USD", "2026-11-28"), 1 / 1.25, "Saturday: Friday's rate");
	assert.equal(toEur.factor("USD", "2026-11-29"), 1 / 1.25, "Sunday: Friday's rate");
	assert.equal(toEur.factor("USD", "2026-11-30"), 1, "Monday: its own");
	assert.equal(toEur.factor("EUR", "2026-11-29"), 1, "the euro is 1 every day");
	const toGbp = converter(rows, "GBP");
	assert.equal(toGbp.factor("USD", "2026-11-28"), 0.85 / 1.25);
	assert.equal(toGbp.factor("EUR", "2026-11-28"), 0.85);
	assert.equal(toGbp.factor("GBP", "2026-11-28"), 1);
	// A currency the ECB doesn't publish has no rate at all: never 0, it is left out.
	assert.equal(toEur.factor("ARS", "2026-11-28"), null);
	assert.ok(!toEur.kept.includes("ARS"));
	assert.ok(["EUR", "USD", "GBP", "JPY", "SEK"].every((c) => toEur.kept.includes(c)));
	// A holiday week: the latest earlier rate, however far back.
	assert.equal(converter(await loadRates(env.DB, "2026-12-24", "2026-12-28"), "EUR").factor("USD", "2026-12-26"), 1);
});

test("a day before the first stored rate uses the earliest one, and a target without rates converts only itself", async (t) => {
	await clearRates(t);
	await storeRates(env.DB, parseEcb(HISTORY));
	const rows = await loadRates(env.DB, "2026-11-01", "2026-11-26");
	assert.equal(converter(rows, "EUR").factor("USD", "2026-11-01"), 1 / 1.04);
	const toChf = converter(rows, "CHF");
	assert.equal(toChf.factor("CHF", "2026-11-01"), 1);
	assert.equal(toChf.factor("USD", "2026-11-01"), null);
	assert.deepEqual(toChf.kept, ["CHF"]);
	// A range wholly before the first stored rate (the previous period of a summary, say) still gets the earliest one of
	// each currency: none is dropped for having no rate inside the range.
	const before = await loadRates(env.DB, "2026-10-01", "2026-10-31");
	assert.deepEqual(
		before.filter((r) => r.currency === "USD").map((r) => r.day),
		["2026-11-26"],
	);
	assert.equal(converter(before, "EUR").factor("USD", "2026-10-15"), 1 / 1.04);
	assert.ok(converter(before, "GBP").kept.includes("USD"));
});

test("the fx job is daily at 16:30 UTC, fits a tick, and asks the ECB for nothing while no reporting currency is set", async (t) => {
	const job = JOBS.find((j) => j.name === "fx");
	assert.ok(job);
	assert.deepEqual([job.every, job.at, job.budget, job.fetches], [24 * 60, FX_AT, FX_BUDGET, 1]);
	assert.equal(FX_AT, 16.5);
	const day = Date.parse("2031-03-03T00:00Z");
	const ranToday = day + 10 * 60 * MINUTE;
	assert.ok(!due(job, ranToday, day + 16 * 60 * MINUTE + 25 * MINUTE), "not before 16:30");
	assert.ok(due(job, ranToday, day + 16 * 60 * MINUTE + 30 * MINUTE), "from 16:30");
	await clearRates(t);
	const calls = ecb(t);
	const [ran] = await runDue(env, day + 17 * 60 * MINUTE, "fx");
	assert.deepEqual(ran, { name: "fx", ok: true, outcome: "no reporting currency: nothing fetched" });
	assert.equal(calls.length, 0);
});

test("the fx job backfills 90 days until a backfill has worked, then fetches the day's rates: one fetch, within its budget", async (t) => {
	await clearRates(t);
	const calls = ecb(t);
	await putSetting(env.DB, CURRENCY_SETTING, "EUR");
	const at = Date.parse("2026-12-04T16:30Z");
	const counted = countingQueries();
	const [first] = await runDue(counted.env, at, "fx");
	assert.ok(first.ok, first.outcome);
	assert.match(first.outcome, /^3 days of rates from the ECB's 90-day history, latest 2026-11-30$/);
	// The runner's own (its read of job_runs, the lease and the record), and the run's within its budget.
	assert.equal(counted.count(), 1 + 2 + FX_BUDGET, `${counted.count()} queries`);
	const [second] = await runDue(env, at + DAY, "fx");
	assert.match(second.outcome, /^1 day of rates, latest 2026-12-04$/, "the history is there now");
	assert.deepEqual(
		calls.map((c) => c.url),
		[ECB_90_DAYS, ECB_DAILY],
	);
	// The request carries nothing of the deployment or its players: a plain GET of the public file.
	for (const { init } of calls) {
		assert.equal(init.method ?? "GET", "GET");
		assert.equal(init.body, undefined);
		assert.deepEqual([...new Headers(init.headers).keys()], ["accept"]);
	}
	const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM fx_rates").first<{ n: number }>();
	assert.equal(n?.n, 12 + 29);
});

test("an ECB failure is the fx job's error, and the next day tries again", async (t) => {
	await clearRates(t);
	ecb(t, 503);
	await putSetting(env.DB, CURRENCY_SETTING, "USD");
	const [ran] = await runDue(env, Date.parse("2026-12-07T16:30Z"), "fx");
	assert.equal(ran.ok, false);
	assert.match(ran.outcome, /The ECB answered 503/);
	const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM fx_rates").first<{ n: number }>();
	assert.equal(left?.n, 0);
});

test("an ECB that never answers is given up on after the timeout, as an error the next run retries", async (t) => {
	await clearRates(t);
	const fake = mock.method(
		globalThis,
		"fetch",
		(_input: RequestInfo | URL, init: RequestInit = {}) =>
			new Promise<Response>((_, fail) => {
				// Never answers: only the request's signal ends it.
				init.signal?.addEventListener("abort", () => fail(init.signal?.reason));
			}),
	);
	t.after(() => fake.mock.restore());
	await assert.rejects(refreshRates(env.DB, false, 20), /The ECB didn't answer within/);
});
