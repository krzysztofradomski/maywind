// The query plans of what runs all day: every statement the 5-minute jobs and the public status page send to D1,
// recorded as they run and explained by SQLite against the migrations' schema. A plan that scans a table growing with
// the deployment (events, audit, alerts, status_days…) reads all of it on every tick or page load, and D1 Free's
// 5 million rows read a day would run out, stopping the whole deployment's database.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { mock, test } from "node:test";
import { append, type EventRow } from "../../src/db.ts";
import { CURRENCY_SETTING, FX_HISTORY, storeRates } from "../../src/fx.ts";
import { JOBS, putSetting, runDue } from "../../src/jobs.ts";
import { runMetric, summary } from "../../src/metrics.ts";
import { api, type Created, env, handle, useWorker } from "../worker.ts";

useWorker({ seed: true });

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Tables a plan may read whole, each bounded by something other than the deployment's growth. */
const SMALL: Record<string, string> = {
	job_runs: "one row per registered job",
	settings: "a handful of deployment-wide keys",
	channels: "at most 20 channels (MAX_CHANNELS)",
	reports: "at most 20 reports in the deployment",
	status_notes: "at most 100 notes",
	projects:
		"one row per game, read whole by a portfolio report (at most 20 reports, each once per slot) and by the daily housekeeping for the games with a retention period",
};

// The schema, in a database of its own, to explain the statements against.
const schema = new DatabaseSync(":memory:");
for (const file of readdirSync("migrations").sort()) schema.exec(readFileSync(`migrations/${file}`, "utf8"));
const tables = new Set(
	(schema.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
		(r) => r.name,
	),
);

/** The real tables a statement's plan reads whole. An alias in the plan is resolved through the statement's own
 *  FROM and JOIN clauses; a CTE, a subquery or json_each isn't a table. */
function scans(sql: string): string[] {
	const plan = schema.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[];
	const found: string[] = [];
	for (const { detail } of plan) {
		const m = /^SCAN (\w+)/.exec(detail);
		if (!m) continue;
		const name = m[1];
		if (tables.has(name)) {
			found.push(name);
			continue;
		}
		const aliased = new RegExp(`\\b(?:FROM|JOIN)\\s+(\\w+)\\s+(?:AS\\s+)?${name}\\b`, "i").exec(sql);
		if (aliased && tables.has(aliased[1])) found.push(aliased[1]);
	}
	return found;
}

// The bindings with a D1 that records every statement prepared on it.
function recording(): { env: Env; sql: Set<string> } {
	const sql = new Set<string>();
	const DB = new Proxy(env.DB, {
		get(target, key) {
			if (key === "prepare")
				return (text: string) => {
					sql.add(text);
					return target.prepare(text);
				};
			const value: unknown = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return { env: { ...env, DB }, sql };
}

const event = (install: string, ts: number, over: Partial<EventRow> = {}): EventRow => ({
	install_id: install,
	session_id: `s-${install}`,
	platform: "windows",
	runtime: "browser",
	version: "1.0.0",
	type: "progress",
	name: "level-1",
	status: "complete",
	value: null,
	item: null,
	currency: null,
	fields: null,
	detail: null,
	fp: null,
	country: null,
	ts,
	day: new Date(ts).toISOString().slice(0, 10),
	...over,
});

test("no statement the 5-minute jobs or the public status page run reads a growing table whole", async (t) => {
	const fake = mock.method(globalThis, "fetch", async () => new Response("ok"));
	t.after(() => fake.mock.restore());
	const now = Math.floor(Date.now() / (5 * MINUTE)) * 5 * MINUTE;
	// A game with events, alerts of every fast kind and a few daily ones, and reports, all due.
	const game = (await api<Created>("/games", { method: "POST", body: { name: "Planned" } })).body.id;
	await append(env.DB, game, [
		event("p1", now - 7 * HOUR),
		event("p2", now - 2 * DAY),
		event("p2", now - 2 * DAY, { type: "error", status: "error", name: "boom", fp: "00000000000000aa" }),
	]);
	const ch = (
		await api<{ id: string }>("/channels", {
			method: "POST",
			body: { name: "Plans hook", kind: "webhook", target: "https://hooks.example.com/plans" },
		})
	).body.id;
	const rules = [
		{ kind: "quiet", hours: 6 },
		{ kind: "refusals", min: 1 },
		{ kind: "threshold", metric: "errors", window: "1h", op: ">", value: 0 },
		{ kind: "threshold", metric: "dau", window: "24h", op: "<", value: 100 },
		{ kind: "new_error" },
		{ kind: "regressed_error" },
		{ kind: "anomaly", metric: "dau", sd: 3 },
		{ kind: "change", metric: "errors", window: "24h", pct: 10 },
	];
	for (const [i, rule] of rules.entries()) {
		const made = await api(`/games/${game}/alerts`, {
			method: "POST",
			body: { name: `plan ${i}`, rule, channels: [ch] },
		});
		assert.equal(made.status, 201, JSON.stringify(rule));
	}
	const schedule = { every: "day", hour: 0 };
	const content = { summary: true, findings: true, experiments: true, errors: true };
	assert.equal(
		(
			await api(`/games/${game}/reports`, {
				method: "POST",
				body: { name: "Plan daily", schedule, content, channels: [ch] },
			})
		).status,
		201,
	);
	assert.equal(
		(
			await api("/reports", {
				method: "POST",
				body: { name: "Plan portfolio", schedule, content: { summary: true, findings: true }, channels: [ch] },
			})
		).status,
		201,
	);

	const recorded = recording();
	// The runner itself, then every 5-minute job, on a tick where their work is due; the daily alerts too, as they
	// share the alert job's statements. The reports wait for their first slot, a day on.
	for (const job of JOBS.filter((j) => j.every === 5 || j.name === "alerts-daily"))
		for (const at of [now, now + DAY + 5 * MINUTE]) {
			const ran = await runDue(recorded.env, at, job.name);
			assert.ok(
				ran.every((r) => r.ok),
				JSON.stringify(ran),
			);
		}
	// The public page, on the admin's host with the setting and on STATUS_HOST.
	await putSetting(env.DB, "status_page", "public");
	try {
		for (const path of ["/status.json", "/status/"]) {
			await handle(new Request(`http://x${path}`), recorded.env);
			await handle(new Request(`http://status.example.test${path}`), {
				...recorded.env,
				STATUS_HOST: "status.example.test",
			});
		}
	} finally {
		await putSetting(env.DB, "status_page", null);
	}

	assert.ok(recorded.sql.size > 20, `${recorded.sql.size} statements recorded`);
	const problems: string[] = [];
	for (const sql of recorded.sql)
		for (const table of scans(sql))
			if (!(table in SMALL)) problems.push(`${table}: ${sql.replace(/\s+/g, " ").slice(0, 300)}`);
	assert.deepEqual(problems, []);
});

// The daily export runs every 5 minutes while a day is left to write, a few pages a run: each statement seeks.
test("the export job's statements seek by key: the day's first and last rid, its pages, its cursor", async (t) => {
	const fake = mock.method(globalThis, "fetch", async () => new Response(null, { status: 200 }));
	t.after(() => fake.mock.restore());
	const game = (await api<Created>("/games", { method: "POST", body: { name: "Exported" } })).body.id;
	const at = Date.parse("2031-05-02T02:00Z");
	await append(env.DB, game, [event("x1", at - DAY), event("x2", at - DAY), event("x2", at)]);
	await putSetting(
		env.DB,
		"export",
		JSON.stringify({
			target: "s3",
			endpoint: "https://s3.example.com",
			bucket: "b",
			region: "auto",
			prefix: "",
			games: [game],
		}),
	);
	const recorded = recording();
	Object.assign(recorded.env, { EXPORT_S3_KEY_ID: "k", EXPORT_S3_SECRET: "s" });
	try {
		// The walk visits one game a run: enough runs to reach this one, and to finish its day.
		for (let i = 0; i < 40; i++) {
			const ran = await runDue(recorded.env, at, "export");
			assert.ok(
				ran.every((r) => r.ok),
				JSON.stringify(ran),
			);
		}
	} finally {
		await putSetting(env.DB, "export", null);
	}
	assert.ok(fake.mock.callCount() >= 2, "the day's events and installs were written");
	const statements = [...recorded.sql];
	assert.ok(statements.some((s) => /MIN\(rid\)/.test(s) && /MAX\(rid\)/.test(s)));
	assert.ok(statements.some((s) => /FROM inst\b/.test(s) && /first_day/.test(s)));
	for (const sql of statements)
		assert.deepEqual(
			scans(sql).filter((table) => !(table in SMALL)),
			[],
			sql,
		);
	const installs = statements.find((s) => /FROM inst\b/.test(s)) ?? "";
	const plan = (schema.prepare(`EXPLAIN QUERY PLAN ${installs}`).all() as { detail: string }[]).map((r) => r.detail);
	assert.ok(!plan.some((d) => /TEMP B-TREE/.test(d)), `sorted again: ${plan.join(" | ")}`);
});

// Paging raw events isn't a job, but a download runs it once per page, thousands of times for a big game: each page
// must seek to its cursor, not read the range (or the game) again.
test("a raw events page seeks by rid and an installs page by id, without reading the range again", async () => {
	const game = (await api<Created>("/games", { method: "POST", body: { name: "Paged" } })).body.id;
	const day = new Date().toISOString().slice(0, 10);
	await append(env.DB, game, [event("q1", Date.now()), event("q2", Date.now())]);
	const opening = await api<{ next: string }>(`/games/${game}/events?from=${day}&to=${day}&limit=1`);
	const recorded = recording();
	for (const path of [
		`/games/${game}/events?from=${day}&to=${day}&limit=1`,
		`/games/${game}/events?from=${day}&to=${day}&types=progress,error&after=${opening.body.next}&limit=1`,
		`/games/${game}/installs?limit=1`,
		`/games/${game}/installs?after=q1&limit=1`,
	]) {
		const res = await handle(
			new Request(`http://x/api${path}`, { headers: { authorization: "Bearer s3cret" } }),
			recorded.env,
		);
		assert.equal(res.status, 200, path);
	}
	const pages = [...recorded.sql].filter((s) => /\bwin\b|FROM inst\b/.test(s));
	// The two installs pages are one statement with other values.
	assert.equal(pages.length, 3, pages.join("\n"));
	for (const sql of pages) {
		assert.deepEqual(scans(sql), [], sql);
		const plan = (schema.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail);
		assert.ok(!plan.some((d) => /TEMP B-TREE/.test(d)), `sorted again: ${plan.join(" | ")}`);
		assert.ok(
			plan.some((d) =>
				/SEARCH (events USING COVERING INDEX events_in_order \(project_id=\? AND rowid>\? AND rowid<\?\)|install_log USING PRIMARY KEY \(project_id=\? AND install_id>\?\))/.test(
					d,
				),
			),
			plan.join(" | "),
		);
		// Only the first page reads the range, for its first and last rid in one statement; the next carry them.
		const first = /MIN\(rid\)/.test(sql) && /MAX\(rid\)/.test(sql);
		if (!first) assert.ok(!plan.some((d) => /events_by_day/.test(d)), `read the range again: ${plan.join(" | ")}`);
	}
	assert.equal(pages.filter((s) => /MIN\(rid\)/.test(s) && /MAX\(rid\)/.test(s)).length, 1, "the first page's bounds");
});

// Housekeeping is daily, but a game's retention deletes from events, the biggest table: each chunk must seek the
// game's old days by events_by_day, and finding the games with something to delete must not read their events.
test("prune's retention finds the games by key and deletes each chunk of old events through events_by_day", async () => {
	const game = (await api<Created>("/games", { method: "POST", body: { name: "Retained plan" } })).body.id;
	await env.DB.prepare("UPDATE projects SET retention_days = 7 WHERE id = ?").bind(game).run();
	await append(env.DB, game, [event("r1", Date.now() - 20 * DAY), event("r2", Date.now())]);
	const recorded = recording();
	const ran = await runDue(recorded.env, Date.now(), "prune");
	assert.ok(
		ran.every((r) => r.ok),
		JSON.stringify(ran),
	);
	const statements = [...recorded.sql].filter((s) => /\bevents\b/.test(s));
	assert.equal(statements.length, 2, statements.join("\n"));
	for (const sql of statements) {
		assert.deepEqual(
			scans(sql).filter((table) => !(table in SMALL)),
			[],
			sql,
		);
		const plan = (schema.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail);
		assert.ok(
			plan.some((d) =>
				/SEARCH events (EXISTS )?USING COVERING INDEX events_by_day \(project_id=\? AND day<\?\)/.test(d),
			),
			plan.join(" | "),
		);
	}
	const left = await env.DB.prepare("SELECT install_id FROM events WHERE project_id = ?").bind(game).all();
	assert.deepEqual(
		left.results.map((r) => r.install_id),
		["r2"],
	);
});

// Revenue in a reporting currency is read by the reports and alert jobs, every 5 minutes, as well as by the charts: the
// rates by their key (a currency, then a range of days), the events by their day as without conversion, and no
// statement binding more than D1's 100 values. The fx job itself reads no table whole.
test("revenue in a reporting currency reads the rates by key and the events by day, bounded in time", async (t) => {
	const fake = mock.method(
		globalThis,
		"fetch",
		async () => new Response(readFileSync("test/fixtures/ecb-daily.xml", "utf8")),
	);
	t.after(async () => {
		fake.mock.restore();
		await putSetting(env.DB, CURRENCY_SETTING, null);
		await putSetting(env.DB, FX_HISTORY, null);
		await env.DB.prepare("DELETE FROM fx_rates").run();
	});
	const game = (await api<Created>("/games", { method: "POST", body: { name: "Converted plan" } })).body.id;
	const at = Date.now();
	const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
	await storeRates(env.DB, [
		{ day: day(at - 40 * DAY), rates: { USD: 1.1, GBP: 0.9 } },
		{ day: day(at - 2 * DAY), rates: { USD: 1.2, GBP: 0.8 } },
	]);
	await putSetting(env.DB, CURRENCY_SETTING, "GBP");
	await putSetting(env.DB, FX_HISTORY, "2000-01-01");
	await append(env.DB, game, [
		event("c1", at - DAY, { type: "business", name: "pack", value: 2, currency: "USD" }),
		event("c2", at, { type: "business", name: "gems", value: 3, currency: "EUR" }),
		event("c3", at, { type: "business", name: "gems", value: 3, currency: "ARS" }),
	]);
	const recorded = recording();
	const bound: number[] = [];
	const DB = new Proxy(recorded.env.DB, {
		get(target, key) {
			if (key === "prepare")
				return (text: string) => {
					const statement = target.prepare(text);
					return new Proxy(statement, {
						get(s, k) {
							if (k === "bind")
								return (...values: unknown[]) => {
									bound.push(values.length);
									return s.bind(...values);
								};
							const value: unknown = Reflect.get(s, k);
							return typeof value === "function" ? value.bind(s) : value;
						},
					});
				};
			const value: unknown = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	const f = { from: day(at - 29 * DAY), to: day(at) };
	for (const metric of ["revenue", "arpdau", "ltv_curve", "top_items", "spend_per_payer_dist", "platforms"])
		await runMetric({ db: DB, id: game, f }, metric);
	await summary({ db: DB, id: game, f, dim: null, event: null, segment: null });
	const ran = await runDue(recorded.env, Date.parse(`${day(at)}T16:30Z`), "fx");
	assert.ok(
		ran.every((r) => r.ok),
		JSON.stringify(ran),
	);
	const statements = [...recorded.sql];
	for (const sql of statements)
		assert.deepEqual(
			scans(sql).filter((table) => !(table in SMALL)),
			[],
			sql,
		);
	assert.ok(Math.max(...bound) <= 100, `${Math.max(...bound)} values bound`);
	const planOf = (sql: string) =>
		(schema.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail);
	const rates = statements.filter((s) => /FROM json_each\(\?1\) AS c\)/.test(s) && /JOIN fx_rates/.test(s));
	assert.equal(rates.length, 1, statements.join("\n"));
	const ratesPlan = planOf(rates[0]);
	assert.ok(
		ratesPlan.some((d) => /SEARCH r USING PRIMARY KEY \(currency=\? AND day>\? AND day<\?\)/.test(d)),
		ratesPlan.join(" | "),
	);
	assert.ok(
		ratesPlan.some((d) => /SEARCH p USING PRIMARY KEY \(currency=\? AND day<\?\)/.test(d)),
		ratesPlan.join(" | "),
	);
	// Each converted read of events seeks the game's events by an index, as the unconverted ones do. Those grouped per
	// currency and day (revenue, LTV) read the range by day; those converted row by row walk the period's days (the fx
	// CTE, never the inner loop) and seek each day's events.
	const converted = statements.filter((s) => /\bfx_k\b|AS cur\b/.test(s));
	assert.ok(converted.length >= 5, converted.join("\n"));
	for (const sql of converted) {
		const plan = planOf(sql);
		const seek = plan.findIndex((d) =>
			/SEARCH (e|events) USING (COVERING )?INDEX events_by_(day|install|ts|type_ts) \(project_id=\?/.test(d),
		);
		assert.ok(seek >= 0, `${sql}\n${plan.join(" | ")}`);
		if (/\bfx_k\b/.test(sql)) {
			// The days outside, and for each only its own events: a seek by that day's first and last ms.
			const days = plan.findIndex((d) => /^SCAN fx\b/.test(d));
			assert.ok(days >= 0 && days < seek, `${sql}\n${plan.join(" | ")}`);
			assert.match(plan[seek], /events_by_(ts|type_ts) \(project_id=\?( AND type=\?)? AND ts>\? AND ts<\?\)/);
		}
	}
	const byDay = statements.filter((s) => /AS cur\b/.test(s) && !/\bfi i\b/.test(s));
	for (const sql of byDay)
		assert.ok(
			planOf(sql).some((d) => /events_by_day \(project_id=\? AND day>\? AND day<\?\)/.test(d)),
			`${sql}\n${planOf(sql).join(" | ")}`,
		);
});
