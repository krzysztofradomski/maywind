// The metric engine (src/metrics.ts and src/catalogue.ts): every metric, every breakdown, and the headline numbers.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { HealthReport as AdminHealth, Game } from "../../admin/src/lib.ts";
import { type Dim, METRICS } from "../../src/catalogue.ts";
import { DEMO_PARTS } from "../../src/demo.ts";
import {
	addDays,
	customFunnel,
	type Filters,
	type HealthReport,
	type Insight,
	LAST_EVENT_SQL,
	type live,
	MEDIAN_ROW_LIMIT,
	runMetric,
	type SeriesResult,
	type Summary,
	type TableResult,
} from "../../src/metrics.ts";
import type { FunnelDef, SegmentDef } from "../../src/segments.ts";
import { api, batch, type Created, env, now, post, send, today, useWorker } from "../worker.ts";

type Live = Awaited<ReturnType<typeof live>>;

useWorker({ seed: true });

test("metrics for one game never include another game's data", async () => {
	const a = (await api<TableResult>("/games/A/metrics/top_errors")).body;
	assert.equal(
		a.rows.some((r) => r.message === "only-in-B"),
		false,
	);
	const b = (await api<TableResult>("/games/B/metrics/top_errors")).body;
	assert.deepEqual(
		b.rows.map((r) => r.message),
		["only-in-B"],
	);
	const events = (await api<TableResult>("/games/A/metrics/top_events")).body;
	assert.equal(
		events.rows.some((r) => r.name === "b-secret"),
		false,
	);
	assert.equal((await api("/games/nope/metrics/dau")).status, 404);
	assert.equal((await api("/games/A/metrics/nope")).status, 400);
	assert.equal((await api("/games/A/metrics/wau?dim=platform")).status, 400);
	assert.equal((await api("/games/A/metrics/dau?from=2026-13-99")).status, 400);
});

test("the demo game seeds and every metric runs with every breakdown", async () => {
	for (const part of [0, DEMO_PARTS - 1])
		assert.equal((await api("/demo", { method: "POST", body: { part } })).status, 200);
	assert.equal((await api("/games/A/simulate", { method: "POST" })).status, 400);
	const before = (await api<Game>("/games/demo")).body.meta;
	assert.ok((await api<{ events: number }>("/games/demo/simulate", { method: "POST" })).body.events > 50);
	const after = (await api<Game>("/games/demo")).body.meta;
	assert.deepEqual(
		after.versions.map((v) => [v.version, v.first_day]),
		before.versions.map((v) => [v.version, v.first_day]),
		"simulated players don't move release days",
	);
	assert.equal(after.installs, before.installs, "simulated players are installs the demo already has");

	// A metric that needs a funnel (custom_funnel) runs with this one, saved on the demo game.
	const loop: FunnelDef = {
		steps: [{ type: "design", name: "tutorial:*" }, { type: "design", name: "shop:open" }, { type: "business" }],
		window_hours: 168,
	};
	assert.equal(
		(await api("/games/demo/funnels/loop", { method: "PUT", body: { name: "Loop", def: loop } })).status,
		200,
	);
	for (const m of METRICS) {
		for (const dim of [null, ...(m.dims ?? [])]) {
			const qs = new URLSearchParams({
				...(dim ? { dim } : {}),
				...(m.event === "custom" ? { event: "shop:*" } : {}),
				...(m.needs === "funnel" ? { funnel: "loop" } : {}),
			});
			const res = await api<SeriesResult>(`/games/demo/metrics/${m.id}?${qs}`);
			assert.equal(res.status, 200, `${m.id} by ${dim}: ${JSON.stringify(res.body)}`);
			assert.equal(res.body.kind, m.kind, m.id);
			if (m.kind === "series") {
				assert.equal(res.body.days.length, 30, m.id);
				assert.ok(
					res.body.series.length >= 1 && res.body.series.length <= 8,
					`${m.id} by ${dim} has ${res.body.series.length} series`,
				);
				assert.ok(
					res.body.series.every((s) => s.values.length === 30),
					m.id,
				);
			}
			// Every metric also runs with a segment. This only checks that the segmented SQL runs (spent >= 0 is everyone,
			// so it runs on real rows); test/unit/segments.test.ts checks what segments do to the numbers.
			const segment: SegmentDef = { match: "all", rules: [{ kind: "spent", op: ">=", amount: 0 }] };
			const narrowed = await runMetric(
				{
					db: env.DB,
					id: "demo",
					f: { from: addDays(today, -29), to: today },
					dim: dim ?? null,
					event: m.event === "custom" ? "shop:*" : null,
					funnel: m.needs === "funnel" ? loop : null,
					segment,
				},
				m.id,
			);
			assert.equal(narrowed.kind, m.kind, `${m.id} by ${dim} with a segment`);
		}
	}
	// The demo game has data for all of these, so the numbers are read as numbers; a gap would fail the comparison.
	type Filled = { total: number; series: { values: number[] }[] };
	const dau = (await api<Filled>("/games/demo/metrics/dau")).body;
	assert.ok(dau.total > 20, "demo has daily players");
	const curve = (await api<Filled>("/games/demo/metrics/retention_curve")).body.series[0].values;
	assert.equal(curve[0], 100);
	assert.ok(curve[1] > 15 && curve[1] < 80 && curve[7] < curve[1], `retention decays: ${curve.slice(0, 8).join(", ")}`);
	const funnel = (await api<{ rows: { stage: string; reached: number }[] }>("/games/demo/metrics/funnel")).body.rows;
	assert.equal(funnel[0].stage, "level-01");
	assert.ok(funnel[0].reached >= funnel[3].reached);
	const ios = (await api<Filled>("/games/demo/metrics/dau?platform=ios")).body;
	assert.ok(ios.total < dau.total, "filters narrow the result");

	const s = (await api<Summary & { insights: Insight[] }>("/games/demo/summary")).body;
	assert.ok(s.current.active_installs > 0 && s.current.sessions > 0 && (s.current.d1 ?? 0) > 0);
	assert.equal(s.dau_by_day.length, 30);
	assert.ok(Array.isArray(s.insights) && s.insights.length >= 1);
	assert.ok(s.insights.every((i) => i.title && i.detail && i.dashboard));

	const g = (await api<Game>("/games/demo")).body;
	assert.ok(g.meta.versions.length >= 3 && g.meta.events.includes("shop:buy") && g.meta.stages.includes("level-01"));
	const lv = (await api<Live>("/games/demo/live")).body;
	assert.equal(lv.per_minute.length, 30);
	assert.ok(
		lv.events.every((e) => Number(e.ts) <= lv.now),
		"nothing from the future",
	);
	const ex = (await api<{ experiments: { results: { variant: string }[] }[] }>("/games/demo/experiments")).body
		.experiments[0];
	assert.deepEqual(
		ex.results.map((r) => r.variant),
		["control", "easier"],
	);
	assert.equal(
		(await (await send("/v1/c?k=pk_demo")).json<{ values: Record<string, unknown> }>()).values.daily_reward_coins,
		150,
	);
});

test("a tiny known game gives exact headline numbers", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Exact" } })).body;
	const t1 = Date.now(),
		t0 = Math.max(t1 - 4000, t1 - (t1 % 86400000)); // both today (UTC)
	await post(
		batch({
			key,
			install: "install-x1",
			session: "session-x1",
			events: [
				{ type: "session_start", ts: t0 },
				{ type: "progress", name: "level-1", status: "complete", ts: t0 },
				{ type: "business", name: "pack", value: 2.5, currency: "USD", ts: t0 },
				{ type: "error", name: "boom", ts: t1 },
			],
		}),
	);
	await post(batch({ key, install: "install-x2", session: "session-x2", events: [{ type: "session_start", ts: t1 }] }));
	const { current, previous, currency } = (await api<Summary>(`/games/${id}/summary`)).body;
	assert.equal(currency, "USD");
	assert.deepEqual(current, {
		active_installs: 2,
		paying_installs: 1,
		dau: 0.1,
		new_installs: 2,
		sessions: 2,
		session_length: Math.round(((t1 - t0) / 1000 / 2) * 100) / 100,
		stickiness: 100,
		d1: null,
		d7: null,
		revenue: 2.5,
		arpdau: 1.25,
		error_free_sessions: 50,
		errors: 1,
		events: 5,
	});
	assert.deepEqual(previous, {
		active_installs: 0,
		paying_installs: 0,
		dau: 0,
		new_installs: 0,
		sessions: 0,
		session_length: null,
		stickiness: null,
		d1: null,
		d7: null,
		revenue: 0,
		arpdau: null,
		error_free_sessions: null,
		errors: 0,
		events: 0,
	});
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Exact" } });
});

test("each Overview headline is the total of that metric's own chart", async () => {
	const pairs: Partial<Record<keyof Summary["current"], string>> = {
		dau: "dau",
		new_installs: "new_installs",
		sessions: "sessions",
		session_length: "session_length",
		stickiness: "stickiness",
		d1: "d1",
		d7: "d7",
		revenue: "revenue",
		arpdau: "arpdau",
		error_free_sessions: "error_free_sessions",
		errors: "errors",
		events: "events_total",
	};
	for (const game of ["demo", "A"]) {
		const { current } = (await api<Summary>(`/games/${game}/summary`)).body;
		for (const [key, metric] of Object.entries(pairs) as [keyof Summary["current"], string][]) {
			const chart = (await api<SeriesResult>(`/games/${game}/metrics/${metric}`)).body;
			assert.equal(current[key], chart.total, `${game}: ${key}`);
		}
	}
	// A handful of installs is too few to call a retention rate, on the Overview and on the chart alike.
	assert.equal((await api<SeriesResult>("/games/A/metrics/d1")).body.total, null);
});

test("runtime splits and filters the metrics as platform does, and the game lists its runtimes", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Runtimes" } })).body;
	const play = (install: string, platform: string, runtime: string) =>
		post(batch({ key, install, session: `session-${install}`, platform, runtime }, { ts: now }));
	await play("install-r1", "windows", "browser");
	await play("install-r2", "windows", "app");
	await play("install-r3", "ios", "app");
	const last = async (metric: string, query: string) =>
		Object.fromEntries(
			(await api<SeriesResult>(`/games/${id}/metrics/${metric}${query}`)).body.series.map((s) => [
				s.key,
				s.values.at(-1),
			]),
		);
	assert.deepEqual(await last("dau", "?dim=runtime"), { app: 2, browser: 1 });
	assert.deepEqual(await last("new_installs", "?dim=runtime"), { app: 2, browser: 1 }, "installs keep their runtime");
	assert.deepEqual(Object.values(await last("dau", "?runtime=app")), [2]);
	assert.deepEqual(Object.values(await last("dau", "?runtime=app&platform=windows")), [1]);
	assert.equal((await api(`/games/${id}/metrics/dau?runtime=native`)).status, 400);
	const game = (await api<{ meta: { runtimes: string[] } }>(`/games/${id}`)).body;
	assert.deepEqual(game.meta.runtimes.sort(), ["app", "browser"]);
});

test("web vitals are the 75th percentile, per day and over the period; frame rate is the average", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Vitals" } })).body;
	const yesterday = now - 86400000;
	const perf = (install: string, platform: string, ts: number, values: Record<string, number>) =>
		post(
			batch({
				key,
				install,
				session: `session-${install}`,
				platform,
				events: Object.entries(values).map(([name, value]) => ({ type: "perf", name, value, ts })),
			}),
		);
	await perf("install-v1", "windows", now, { lcp: 1000, fps: 60, slow_frames: 1, cls: 0 });
	await perf("install-v2", "windows", now, { lcp: 2000, fps: 50, slow_frames: 3, cls: 0.1 });
	await perf("install-v3", "ios", now, { lcp: 3000, fps: 30, slow_frames: 10, cls: 0.3 });
	await perf("install-v4", "ios", now, { lcp: 4000, fps: 20, slow_frames: 30, cls: 0.02 });
	await perf("install-v5", "windows", yesterday, { lcp: 9000 });
	const m = async (metric: string, query = "") =>
		(await api<SeriesResult>(`/games/${id}/metrics/${metric}${query}`)).body;

	const lcp = await m("lcp");
	assert.deepEqual([lcp.unit, lcp.totalLabel], ["ms", "overall"]);
	assert.deepEqual(
		lcp.series[0].values.slice(-2),
		[9000, 3000],
		"each day shows the value three in four sessions beat",
	);
	assert.equal(lcp.series[0].values.at(-3), null, "a day with no measurements is a gap, not a zero");
	assert.equal(
		lcp.total,
		4000,
		"the period's own 75th percentile (of 1000, 2000, 3000, 4000, 9000), not an average of the days",
	);
	const byPlatform = Object.fromEntries((await m("lcp", "?dim=platform")).series.map((s) => [s.key, s.values.at(-1)]));
	assert.deepEqual(byPlatform, { windows: 2000, ios: 4000 });
	assert.equal((await m("lcp", "?platform=ios")).total, 4000);
	assert.equal((await m("cls")).total, 0.1);

	const fps = await m("fps");
	assert.deepEqual([fps.series[0].values.at(-1), fps.total, fps.unit], [40, 40, "number"]);
	assert.equal((await m("slow_frames")).total, 11);
	for (const metric of ["inp", "fcp", "ttfb", "load_time"])
		assert.equal((await m(metric)).total, null, `${metric}: nothing measured yet`);

	// Measurements are not gameplay: they stay out of the live feed, but the session they came from still counts.
	const feed = (await api<Live>(`/games/${id}/live`)).body;
	assert.equal(
		feed.events.some((e) => e.type === "perf"),
		false,
	);
	assert.equal(feed.active_installs, 4);
});

test("health lists the last events newest first, with fields, plus the week's counts and the SDKs seen", async () => {
	const at = Date.now();
	await post(
		batch(
			{ sdk: "ts/0.9.0", install: "install-health", session: "session-health" },
			{ type: "design", name: "shop:open", ts: at - 2000, fields: { tab: "gems" } },
		),
	);
	await post(
		batch(
			{ sdk: "ts/0.9.0", install: "install-health", session: "session-health2" },
			{ type: "error", name: "Boss crashed", status: undefined, detail: "at spawn (game.js:1:2)", ts: at - 1000 },
		),
	);
	await post(batch({ install: "install-health" }, { type: "design", name: "bad name" }));
	const { status, body } = await api<HealthReport>("/games/A/health");
	assert.equal(status, 200);
	assert.ok((body satisfies AdminHealth).events); // the two descriptions of the reply must agree
	assert.deepEqual(
		body.events.slice(0, 2).map((e) => [e.type, e.name, e.fields, e.detail]),
		[
			["error", "Boss crashed", null, "at spawn (game.js:1:2)"],
			["design", "shop:open", '{"tab":"gems"}', null],
		],
		"newest first, with fields and detail",
	);
	assert.ok(body.events.length <= 50);
	assert.ok(body.events.every((e, i, all) => i === 0 || e.ts <= all[i - 1].ts));
	const refused = body.counts.find((c) => c.reason === "bad name");
	assert.equal(refused?.n, 1);
	assert.match(refused?.sample ?? "", /bad name/);
	assert.ok((body.counts.find((c) => c.reason === "ok")?.n ?? 0) >= 2);
	assert.ok(
		body.counts.every((c) => !c.reason.startsWith("sdk:")),
		"SDK rows are listed apart",
	);
	assert.deepEqual(
		body.sdks.map((s) => [s.sdk, s.n]),
		[["ts/0.9.0", 2]],
	);
	assert.equal(body.latest_ts_sdk, "1.0.0");
	assert.equal(body.last_event.error, at - 1000);
	assert.equal(body.last_event.design, at - 2000);
	assert.equal(body.last_event.business, undefined, "a type never seen has no time");
});

test("health is one game's only, and needs read access", async () => {
	const b = (await api<HealthReport>("/games/B/health")).body;
	assert.ok(b.events.every((e) => e.name !== "shop:open"));
	assert.deepEqual(b.sdks, []);
	assert.equal((await api("/games/nope/health")).status, 404);
	assert.equal((await api("/games/A/health", { token: null })).status, 401);
});

test("health lists the 20 busiest SDK ids and counts the rest", async () => {
	const day = new Date().toISOString().slice(0, 10);
	await env.DB.prepare("DELETE FROM ingest_health WHERE project_id = 'A'").run();
	for (let i = 0; i < 25; i++)
		await env.DB.prepare("INSERT INTO ingest_health (project_id, day, reason, n) VALUES ('A', ?, ?, ?)")
			.bind(day, `sdk:ts/1.0.${i}`, i + 1)
			.run();
	const { body } = await api<HealthReport>("/games/A/health");
	assert.equal(body.sdks.length, 20);
	assert.equal(body.sdks_more, 5);
	assert.deepEqual(
		body.sdks.slice(0, 2).map((s) => [s.sdk, s.n]),
		[
			["ts/1.0.24", 25],
			["ts/1.0.23", 24],
		],
		"busiest first",
	);
	assert.ok(!body.sdks.some((s) => s.n <= 5), "the five quietest are only counted");
	await env.DB.prepare("DELETE FROM ingest_health WHERE project_id = 'A'").run();
	assert.equal((await api<HealthReport>("/games/A/health")).body.sdks_more, 0);
});

test("the last event of each type is found by index seeks, not by reading all of a game's events", async () => {
	const plan = await env.DB.prepare(
		`EXPLAIN QUERY PLAN WITH ev AS (SELECT * FROM events WHERE project_id = ?1) ${LAST_EVENT_SQL}`,
	)
		.bind("A")
		.all<{ detail: string }>();
	const lines = plan.results.map((r) => r.detail);
	assert.ok(
		lines.some((l) => /USING (COVERING )?INDEX events_by_type_ts/.test(l)),
		lines.join("\n"),
	);
	assert.ok(
		!lines.some((l) => /^SCAN (events|ev)\b(?!.*USING)/.test(l)),
		`no full scan of events:\n${lines.join("\n")}`,
	);
});

// --- custom funnels

const HOUR = 3600000;
const month = { from: addDays(today, -29), to: today };
const newGame = async (name: string) => (await api<Created>("/games", { method: "POST", body: { name } })).body;
const play = (key: string, install: string, events: Record<string, unknown>[], platform = "windows") =>
	post(batch({ key, install, session: `session-${install}`, platform, events }));
const funnelOf = async (id: string, funnel: FunnelDef, dim: Dim | null = null, f: Filters = month) =>
	(await runMetric({ db: env.DB, id, f, dim, funnel }, "custom_funnel")) as TableResult;
const installs = (r: TableResult) => r.rows.map((x) => x.installs);
const open = (ts: number) => ({ type: "design", name: "shop:open", ts });
const buy = (ts: number) => ({ type: "design", name: "shop:buy", ts });
const OPEN_BUY: FunnelDef = {
	steps: [
		{ type: "design", name: "shop:open" },
		{ type: "design", name: "shop:buy" },
	],
	window_hours: 24,
};

test("an ordered funnel counts only installs that did the steps in order within the window", async () => {
	const { id, key } = await newGame("Ordered");
	const t = now - 72 * HOUR;
	// a: open, buy (in order); b: buy, open (wrong order); c: open, buy two days later, past the 24-hour window.
	await play(key, "install-a", [open(t), buy(t + 60000)]);
	await play(key, "install-b", [buy(t), open(t + 60000)]);
	await play(key, "install-c", [open(t), buy(t + 48 * HOUR)]);
	const r = await funnelOf(id, OPEN_BUY);
	assert.equal(r.kind, "funnel");
	assert.deepEqual(
		r.columns.map((c) => c.key),
		["step", "installs", "of_first", "of_previous", "median_seconds"],
	);
	assert.deepEqual(installs(r), [3, 1]);
	assert.deepEqual(r.rows, [
		{ step: "1. shop:open", installs: 3, of_first: 100, of_previous: null, median_seconds: null },
		{ step: "2. shop:buy", installs: 1, of_first: 33.33, of_previous: 33.33, median_seconds: 60 },
	]);
	assert.deepEqual(installs(await funnelOf(id, { ...OPEN_BUY, window_hours: 72 })), [3, 2], "a wider window keeps c");
	// The first step must fall in the period; the steps after it only in the window.
	const before = { from: addDays(today, -40), to: addDays(today, -4) };
	assert.deepEqual(installs(await funnelOf(id, OPEN_BUY, null, before)), [0, 0]);
	// A game with no such events keeps the normal shape, with zeros.
	const empty = await funnelOf((await newGame("No funnel")).id, OPEN_BUY);
	assert.deepEqual(empty.rows, [
		{ step: "1. shop:open", installs: 0, of_first: null, of_previous: null, median_seconds: null },
		{ step: "2. shop:buy", installs: 0, of_first: null, of_previous: null, median_seconds: null },
	]);
});

test("a step name with % or _ matches literally", async () => {
	const { id, key } = await newGame("Literal");
	const t = now - HOUR;
	const error = (name: string, ts: number) => ({ type: "error", name, status: "error", ts });
	await play(key, "install-l1", [error("50%_off", t), open(t + 1000)]);
	await play(key, "install-l2", [error("50xyoff", t), open(t + 1000)]);
	await play(key, "install-l3", [error("50%_offer", t)]);
	const from = (name: string): FunnelDef => ({
		steps: [
			{ type: "error", name },
			{ type: "design", name: "shop:open" },
		],
		window_hours: 1,
	});
	assert.deepEqual(installs(await funnelOf(id, from("50%_off"))), [1, 1], "exact: % and _ are plain characters");
	assert.deepEqual(installs(await funnelOf(id, from("50%_*"))), [2, 1], "a prefix with % and _ is literal too");
	assert.deepEqual(installs(await funnelOf(id, from("5_x*"))), [0, 0], "_ is not a wildcard");
});

test("prefix steps (name 'level_*') match by prefix", async () => {
	const { id, key } = await newGame("Prefix");
	const t = now - HOUR;
	const progress = (name: string, status: string, ts: number) => ({ type: "progress", name, status, ts });
	await play(key, "install-p1", [progress("level_1", "start", t), progress("level_2", "complete", t + 5000)]);
	// LIKE 'level_%' would take this one: "_" matches any character there.
	await play(key, "install-p2", [progress("levelA1", "start", t), progress("levelA1", "complete", t + 5000)]);
	const r = await funnelOf(id, {
		steps: [
			{ type: "progress", name: "level_*", status: "start" },
			{ type: "progress", name: "level_*", status: "complete" },
		],
		window_hours: 1,
	});
	assert.deepEqual(
		r.rows.map((x) => [x.step, x.installs, x.median_seconds]),
		[
			["1. level_* (start)", 1, null],
			["2. level_* (complete)", 1, 5],
		],
	);
	const any = await funnelOf(id, {
		steps: [{ type: "progress" }, { type: "progress", status: "complete" }],
		window_hours: 1,
	});
	assert.deepEqual(
		any.rows.map((x) => [x.step, x.installs]),
		[
			["1. any stage", 2],
			["2. any stage (complete)", 2],
		],
	);
});

test("funnel by platform gives one row set per platform", async () => {
	const { id, key } = await newGame("By platform");
	const t = now - HOUR;
	await play(key, "install-w1", [open(t), buy(t + 1000)], "windows");
	await play(key, "install-w2", [open(t)], "windows");
	await play(key, "install-i1", [open(t)], "ios");
	const r = await funnelOf(id, OPEN_BUY, "platform");
	assert.deepEqual(
		r.columns.map((c) => c.key),
		["platform", "step", "installs", "of_first", "of_previous", "median_seconds"],
	);
	assert.deepEqual(
		r.rows.map((x) => [x.platform, x.step, x.installs, x.of_previous]),
		[
			["windows", "1. shop:open", 2, null],
			["windows", "2. shop:buy", 1, 50],
			["ios", "1. shop:open", 1, null],
			["ios", "2. shop:buy", 0, 0],
		],
	);
	assert.deepEqual(installs(await funnelOf(id, OPEN_BUY, null, { ...month, platform: "ios" })), [1, 0]);
});

test("median times are left out for steps reached by too many installs, with a note", async () => {
	const { id, key } = await newGame("Median cut");
	const t = now - HOUR;
	await play(key, "install-m1", [open(t), buy(t + 10000)]);
	await play(key, "install-m2", [open(t), buy(t + 30000)]);
	await play(key, "install-m3", [open(t), buy(t + 20000)]);
	assert.equal(MEDIAN_ROW_LIMIT, 100_000);
	const c = { db: env.DB, id, f: month, funnel: OPEN_BUY };
	const full = await customFunnel(c);
	assert.equal(full.rows[1].median_seconds, 20, "the middle of 10, 20 and 30 seconds");
	assert.equal(full.note, undefined);
	const cut = await customFunnel(c, 3);
	assert.deepEqual(installs(cut), [3, 3]);
	assert.equal(cut.rows[1].median_seconds, null);
	assert.match(cut.note ?? "", /Median times are left out for steps reached by 3 installs or more/);
});

test("the median's row cap counts every group, not only the groups a breakdown shows", async () => {
	const { id, key } = await newGame("Many versions");
	const t = now - HOUR;
	// 25 versions with one converting install each: a breakdown shows 20 of them, but the median would sort all 25.
	for (let v = 0; v < 25; v++)
		await post(
			batch({
				key,
				install: `install-v${v}`,
				session: `session-v${v}`,
				version: `1.0.${v}`,
				events: [open(t), buy(t + 1000)],
			}),
		);
	const c = { db: env.DB, id, f: month, funnel: OPEN_BUY, dim: "version" as const };
	const shown = await customFunnel(c, 21);
	assert.equal(shown.rows.length, 20 * 2, "the 20 largest groups");
	assert.ok(
		shown.rows.every((r) => r.median_seconds === null),
		"25 installs reached step 2, over the limit of 21",
	);
	assert.match(shown.note ?? "", /Median times are left out for steps reached by 21 installs or more/);
	assert.match(shown.note ?? "", /Showing the 20 largest of 25 groups/);
	const under = await customFunnel(c, 26);
	assert.equal(under.rows[1].median_seconds, 1, "under the limit, the medians are there");
	assert.equal(under.note, "Showing the 20 largest of 25 groups.", "the groups left out are said");
	assert.equal((await customFunnel({ ...c, dim: "platform" })).note, undefined, "no note when every group is shown");
});

test("the window runs from an install's first step-1 event in the period; a later repeat doesn't restart it", async () => {
	const { id, key } = await newGame("First occurrence");
	// Opens the shop and leaves; comes back three days later, opens it again and buys a minute after.
	await play(key, "install-r1", [open(now - 4 * 24 * HOUR), open(now - 24 * HOUR), buy(now - 24 * HOUR + 60000)]);
	assert.deepEqual(installs(await funnelOf(id, OPEN_BUY)), [1, 0]);
});

test("a step after the period's last day still counts while it is within the window", async () => {
	const { id, key } = await newGame("After the period");
	const t = now - 48 * HOUR;
	await play(key, "install-x1", [open(t), buy(t + 30 * HOUR)]);
	const upToStepOne = { from: addDays(today, -29), to: addDays(today, -2) };
	assert.deepEqual(installs(await funnelOf(id, { ...OPEN_BUY, window_hours: 48 }, null, upToStepOne)), [1, 1]);
});

test("each step after the first reads only a time range of its event type, not its whole history", async () => {
	const seen: { sql: string; args: unknown[] }[] = [];
	// Only prepare(...).bind(...).all() is used by projectQuery, so the fake records those and passes them on.
	const db = {
		prepare: (sql: string) => ({
			bind: (...args: unknown[]) => {
				seen.push({ sql, args });
				return env.DB.prepare(sql).bind(...args);
			},
		}),
	} as unknown as D1Database;
	const { id, key } = await newGame("Plan");
	await play(key, "install-q1", [open(now - HOUR), buy(now - HOUR + 1000)]);
	const steps: FunnelDef = {
		steps: [
			{ type: "design", name: "shop:open" },
			{ type: "design", name: "shop:buy" },
			{ type: "progress" },
			{ type: "business" },
		],
		window_hours: 24,
	};
	await runMetric({ db, id, f: month, funnel: steps }, "custom_funnel");
	assert.equal(seen.length, 2, "the counts and the medians");
	for (const { sql, args } of seen) {
		const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.bind(...args)
			.all<{ detail: string }>();
		const lines = plan.results.map((r) => r.detail);
		const ranged = lines.filter((l) => /events_by_type_ts \(project_id=\? AND type=\? AND ts>\? AND ts<\?\)/.test(l));
		const whole = lines.filter((l) => /events_by_type_ts \(project_id=\? AND type=\?\)/.test(l));
		assert.ok(ranged.length >= 3, `each later step reads a range:\n${lines.join("\n")}`);
		assert.equal(whole.length, 0, `no step reads its type's whole history:\n${lines.join("\n")}`);
	}
});
