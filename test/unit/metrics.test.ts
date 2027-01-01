// The metric engine (src/metrics.ts and src/catalogue.ts): every metric, every breakdown, and the headline numbers.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { type TestContext, test } from "node:test";
import type { HealthReport as AdminHealth, Game } from "../../admin/src/lib.ts";
import { PERF_BOOT, PERF_MEMORY } from "../../sdk/wire.ts";
import { type Dim, METRICS } from "../../src/catalogue.ts";
import type { Experiment } from "../../src/config.ts";
import { append, type EventRow, putSetting } from "../../src/db.ts";
import { DEMO_PARTS } from "../../src/demo.ts";
import type { ExperimentResults } from "../../src/explain.ts";
import { ERROR_ID } from "../../src/fingerprint.ts";
import { CURRENCY_SETTING, parseEcb, storeRates } from "../../src/fx.ts";
import {
	addDays,
	type Ctx,
	type CurveResult,
	customFunnel,
	errorGroup,
	errorGroups,
	FIELD_KEYS_SAMPLE,
	type Filters,
	featureMatrix,
	fieldKeys,
	type HealthReport,
	HISTOGRAM_ROW_LIMIT,
	type HistogramResult,
	histogram,
	type Insight,
	judgeExperiments,
	LAST_EVENT_SQL,
	type live,
	MEDIAN_ROW_LIMIT,
	runMetric,
	SCATTER_LIMIT,
	type ScatterResult,
	SDK_VERSIONS,
	type SeriesResult,
	type Summary,
	type TableResult,
} from "../../src/metrics.ts";
import { checkSegment, type FunnelDef, type Matcher, type SegmentDef } from "../../src/segments.ts";
import { api, batch, type Created, env, now, post, send, today, useWorker } from "../worker.ts";

type Live = Awaited<ReturnType<typeof live>>;

useWorker({ seed: true });

// An experiment's results as the pages, reports and alerts read them, given only what a test is about.
type Tested = { id: string; goal: string | null; variants: { name: string; weight: number }[] } & Partial<
	Pick<Experiment, "started_at" | "stopped_at">
>;
const experimentResults = async (db: D1Database, id: string, e: Tested, now?: number) => {
	const experiment: Experiment = {
		name: e.id,
		status: "running",
		audience: null,
		traffic: 100,
		plan: null,
		created_at: 0,
		started_at: null,
		stopped_at: null,
		...e,
		variants: e.variants.map((v) => ({ ...v, values: {} })),
	};
	const [{ results }] = await judgeExperiments(db, id, [experiment], 0, now);
	return results;
};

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
				field: "score", // read by field_value_dist and by dim=field, ignored by the rest
				...(m.needs === "retention" ? { start: JSON.stringify(TUTORIAL), back: JSON.stringify(LAUNCH) } : {}),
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
					field: "score",
					retention: m.needs === "retention" ? { start: TUTORIAL, back: LAUNCH } : null,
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

test("where players came from splits and filters the metrics, and costs reads only when asked for", async () => {
	const { id, key } = await newGame("Sources");
	const come = (install: string, source: string | undefined, sessions = 1) =>
		Promise.all(
			Array.from({ length: sessions }, (_, i) =>
				post(batch({ key, install, session: `session-${install}-${i}`, source })),
			),
		);
	await come("install-it01", "itch.io", 2);
	await come("install-it02", "itch.io");
	await come("install-rd01", "reddit.com");
	await come("install-old1", undefined);
	// The first answer stays, and one that comes late (an offline player's first batch was lost) fills the gap.
	await come("install-it01", "elsewhere.test");
	const f = { from: today, to: today };
	const run = (metric: string, over: { dim?: Dim; source?: string } = {}) =>
		runMetric({ db: env.DB, id, f: { ...f, source: over.source ?? null }, dim: over.dim ?? null }, metric);
	const totals = (r: unknown) => Object.fromEntries((r as SeriesResult).series.map((s) => [s.key, s.values[0]]));
	assert.deepEqual(totals(await run("dau", { dim: "source" })), { "itch.io": 2, "reddit.com": 1, unknown: 1 });
	assert.deepEqual(totals(await run("new_installs", { dim: "source" })), {
		"itch.io": 2,
		"reddit.com": 1,
		unknown: 1,
	});
	assert.equal(((await run("dau", { source: "itch.io" })) as SeriesResult).total, 2);
	assert.equal(((await run("new_installs", { source: "itch.io" })) as SeriesResult).total, 2);
	const table = (await run("sources")) as TableResult;
	assert.deepEqual(
		new Map(table.rows.map((r) => [r.segment, [r.installs, r.new_installs]])),
		new Map([
			["itch.io", [2, 2]],
			["reddit.com", [1, 1]],
			["unknown", [1, 1]],
		]),
	);
	assert.deepEqual((await api<Game>(`/games/${id}`)).body.meta.sources, ["itch.io", "reddit.com"]);

	// Any site can link to a game, and anyone with its key can invent one: the list stays short, the totals whole.
	const many = (await newGame("Many sources")).id;
	await env.DB.prepare(
		`WITH RECURSIVE i(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM i WHERE n < 300)
		INSERT INTO install_log (project_id, install_id, first_day, platform, runtime, version, source)
		SELECT ?, 'i' || n, date('2026-12-01', '+' || (n % 9) || ' day'), 'ios', 'browser', '1', iif(n <= 3, 'top.test', 's' || n) FROM i`,
	)
		.bind(many)
		.run();
	const m = (await api<Game>(`/games/${many}`)).body.meta;
	assert.equal(m.sources.length, 100);
	assert.equal(m.sources[0], "top.test", "the busiest first");
	assert.deepEqual([m.installs, m.first_day], [300, "2026-12-01"]);

	// The source is the install's, looked up per event only by a query that names it.
	const reads = async (over: Parameters<typeof run>[1]) => {
		let n = 0;
		const db = {
			prepare: (sql: string) => ({
				bind: (...args: unknown[]) => ({
					all: async () => {
						const r = await env.DB.prepare(sql)
							.bind(...args)
							.all();
						n += r.meta.rows_read;
						return r;
					},
				}),
			}),
		} as unknown as D1Database; // only what projectQuery uses
		await runMetric({ db, id, f: { ...f, source: over?.source ?? null }, dim: over?.dim ?? null }, "dau");
		return n;
	};
	const plain = await env.DB.prepare(
		"SELECT day, platform, COUNT(DISTINCT install_id) FROM events WHERE project_id = ? AND day = ? GROUP BY 1, 2",
	)
		.bind(id, today)
		.all();
	assert.equal(await reads({ dim: "platform" }), plain.meta.rows_read, "what the events alone take");
	assert.ok((await reads({ dim: "source" })) > plain.meta.rows_read, "and the installs' rows when split by source");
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

test("boot_time and memory are the 75th percentile of what the SDK measured", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Boot" } })).body;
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
	await perf("install-b1", "windows", now, { [PERF_BOOT]: 1000, [PERF_MEMORY]: 100 });
	await perf("install-b2", "windows", now, { [PERF_BOOT]: 2000, [PERF_MEMORY]: 200 });
	await perf("install-b3", "ios", now, { [PERF_BOOT]: 3000, [PERF_MEMORY]: 300 });
	await perf("install-b4", "ios", now, { [PERF_BOOT]: 4000, [PERF_MEMORY]: 400 });
	await perf("install-b5", "windows", yesterday, { [PERF_BOOT]: 9000, [PERF_MEMORY]: 900 });
	const m = async (metric: string, query = "") =>
		(await api<SeriesResult>(`/games/${id}/metrics/${metric}${query}`)).body;

	const boot = await m("boot_time");
	assert.deepEqual([boot.unit, boot.series[0].values.slice(-2), boot.total], ["ms", [9000, 3000], 4000]);
	const memory = await m("memory");
	assert.deepEqual([memory.unit, memory.series[0].values.slice(-2), memory.total], ["mb", [900, 300], 400]);
	const byPlatform = Object.fromEntries(
		(await m("boot_time", "?dim=platform")).series.map((s) => [s.key, s.values.at(-1)]),
	);
	assert.deepEqual(byPlatform, { windows: 2000, ios: 4000 });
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
	assert.deepEqual(body.latest_sdks, SDK_VERSIONS);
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
	assert.match(cut.note ?? "", /Median times are left out for steps reached by 3 players or more/);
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
	assert.match(shown.note ?? "", /Median times are left out for steps reached by 21 players or more/);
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

// --- retention from any start event

type Curve = { kind: "curve"; x: number[]; series: { key: string; values: (number | null)[] }[] };
const DAY_MS = 24 * HOUR;
const retentionOf = async (
	id: string,
	start: Matcher,
	back: Matcher,
	more: { dim?: Dim | null; segment?: SegmentDef | null; f?: Filters } = {},
) =>
	(await runMetric(
		{ db: env.DB, id, f: more.f ?? month, dim: more.dim ?? null, segment: more.segment, retention: { start, back } },
		"event_retention",
	)) as Curve;
test("retention cohorts group by day offset even when events carry a sequence number n", async () => {
	const { id, key } = await newGame("Numbered retention");
	const t = now - 10 * DAY_MS;
	// 20 installs start ten days ago; 5 come back the next day with several events. Each event has its own n, as SDKs
	// send it: grouping by the event column n instead of the day offset would split the cells and miscount them.
	for (let i = 0; i < 20; i++) {
		const events: Record<string, unknown>[] = [{ type: "session_start", ts: t, n: 1 }];
		if (i < 5)
			for (let j = 0; j < 3; j++) events.push({ type: "design", name: "tap", ts: t + DAY_MS + j * 1000, n: 2 + j + i });
		await play(key, `install-num${i}`, events);
	}
	const { series } = (await runMetric(
		{ db: env.DB, id, f: { from: addDays(today, -10), to: addDays(today, -10) }, dim: null },
		"retention_curve",
	)) as Curve;
	assert.equal(series[0].values[1], 25);
});

test("the economy table keeps each in-game currency apart", async () => {
	const { id, key } = await newGame("Two currencies");
	// ev has its own currency column (NULL for resource events): grouping by that name would merge gold and gems.
	await play(key, "install-econ", [
		{ type: "resource", name: "gold", status: "source", value: 10, item: "quest", ts: now },
		{ type: "resource", name: "gems", status: "source", value: 5, item: "quest", ts: now },
	]);
	const { rows } = (await runMetric({ db: env.DB, id, f: month, dim: null }, "economy")) as TableResult;
	assert.deepEqual(
		rows.map((r) => [r.currency, r.item, r.earned]),
		[
			["gold", "quest", 10],
			["gems", "quest", 5],
		],
	);
});

const TUTORIAL: Matcher = { type: "design", name: "tutorial_done" };
const LAUNCH: Matcher = { type: "session_start" };

test("retention from 'tutorial_done' counts returns doing any session_start, day by day", async () => {
	const { id, key } = await newGame("Event retention");
	const t = now - 10 * DAY_MS;
	// 20 installs finish the tutorial ten days ago; 5 launch the game the next day, 2 more three days later.
	for (let i = 0; i < 20; i++) {
		const events: Record<string, unknown>[] = [{ type: "design", name: "tutorial_done", ts: t }];
		if (i < 5) events.push({ type: "session_start", ts: t + DAY_MS });
		if (i >= 5 && i < 7) events.push({ type: "session_start", ts: t + 3 * DAY_MS });
		// Launching on the start event's own day is not a return.
		events.push({ type: "session_start", ts: t + 1000 });
		await play(key, `install-rt${i}`, events);
	}
	const { x, series } = await retentionOf(id, TUTORIAL, LAUNCH);
	assert.equal(series.length, 1);
	assert.equal(x.length, 31);
	const curve = series[0].values;
	assert.equal(curve[0], 100);
	assert.equal(curve[1], 25);
	assert.equal(curve[2], 0, "nobody returned on day 2");
	assert.equal(curve[3], 10, "exactly the third day after, not 'by' it");
	// Installs too young for day N don't count towards it: the cohort is 10 days old today, so day 10 has a value and
	// day 11 has none yet.
	assert.ok(curve[10] !== null && curve[11] === null, `day 10: ${curve[10]}, day 11: ${curve[11]}`);
	const recent = await retentionOf(id, TUTORIAL, LAUNCH, { f: { from: addDays(today, -9), to: today } });
	assert.deepEqual(recent.series, [], "no install started the tutorial in the last 9 days");
	// A different return event: nobody bought anything.
	assert.equal((await retentionOf(id, TUTORIAL, { type: "business" })).series[0].values[1], 0);
	// A segment narrows it like any metric, and a breakdown splits it. 15 installs on iOS finish the tutorial on the
	// same day, and 3 of them launch the next day.
	for (let i = 0; i < 15; i++)
		await play(
			key,
			`install-rt-ios${i}`,
			[{ type: "design", name: "tutorial_done", ts: t }, ...(i < 3 ? [{ type: "session_start", ts: t + DAY_MS }] : [])],
			"ios",
		);
	const only = (platform: string): SegmentDef => ({
		match: "all",
		rules: [{ kind: "attr", attr: "platform", op: "is", values: [platform] }],
	});
	const ios = await retentionOf(id, TUTORIAL, LAUNCH, { segment: only("ios") });
	assert.deepEqual([ios.series[0].values[1], ios.series[0].values[3]], [20, 0], "only the iOS installs' returns");
	const windows = await retentionOf(id, TUTORIAL, LAUNCH, { segment: only("windows") });
	assert.deepEqual([windows.series[0].values[1], windows.series[0].values[3]], [25, 10], "only Windows'");
	assert.equal((await retentionOf(id, TUTORIAL, LAUNCH)).series[0].values[1], Math.round((8 / 35) * 10000) / 100);
	const byPlatform = await retentionOf(id, TUTORIAL, LAUNCH, { dim: "platform" });
	assert.deepEqual(
		byPlatform.series.map((s) => [s.key, s.values[1]]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
		[
			["ios", 20],
			["windows", 25],
		],
	);
});

test("retention needs a start and a return event", async () => {
	await assert.rejects(
		runMetric({ db: env.DB, id: "demo", f: month }, "event_retention"),
		/needs a start and a return event: send start=.*back=/,
	);
});

test("retention reads only a time range of each event type, not its whole history", async () => {
	const seen: { sql: string; args: unknown[] }[] = [];
	const db = {
		prepare: (sql: string) => ({
			bind: (...args: unknown[]) => {
				seen.push({ sql, args });
				return env.DB.prepare(sql).bind(...args);
			},
		}),
	} as unknown as D1Database;
	const { id } = await newGame("Retention plan");
	await runMetric({ db, id, f: month, retention: { start: TUTORIAL, back: { type: "business" } } }, "event_retention");
	assert.ok(seen.length >= 2);
	for (const { sql, args } of seen) {
		const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.bind(...args)
			.all<{ detail: string }>();
		const lines = plan.results.map((r) => r.detail);
		const whole = lines.filter((l) => /events_by_type_ts \(project_id=\? AND type=\?\)/.test(l));
		assert.equal(whole.length, 0, `no read of an event type's whole history:\n${lines.join("\n")}`);
		const ranged = lines.filter((l) => /events_by_day \(project_id=\? AND day>\? AND day<\?\)/.test(l));
		assert.ok(ranged.length >= 1, `every read of events is a range of days:\n${lines.join("\n")}`);
		const events = lines.filter((l) => /SEARCH events|SCAN events/.test(l));
		assert.equal(events.length, ranged.length, `no other way into events:\n${lines.join("\n")}`);
	}
});

test("retention with the largest segment and the largest matchers stays within D1's 100 values", async () => {
	const bound: number[] = [];
	const db = {
		prepare: (sql: string) => ({
			bind: (...args: unknown[]) => {
				bound.push(args.length);
				return env.DB.prepare(sql).bind(...args);
			},
		}),
	} as unknown as D1Database;
	const segment = checkSegment({
		match: "all",
		rules: Array.from({ length: 6 }, (_, i) => ({
			kind: "did",
			event: { type: "progress", name: `level-${i}*`, status: "complete" },
			min: 1,
			max: 9,
			within_days: 30,
		})),
	});
	const start = { type: "progress", name: "level-1*", status: "complete" } as const;
	for (const dim of [null, "platform", "country"] as const)
		await runMetric({ db, id: "demo", f: month, dim, segment, retention: { start, back: start } }, "event_retention");
	assert.ok(bound.length > 0);
	assert.ok(Math.max(...bound) <= 100, `at most ${Math.max(...bound)} values bound`);
});

// --- hourly charts

const at = (day: string, hour: number, minute = 0) => Date.parse(`${day}T00:00:00Z`) + hour * HOUR + minute * 60000;
const hourly = (id: string, metric: string, f: Filters, more: { dim?: Dim | null; segment?: SegmentDef } = {}) =>
	runMetric(
		{ db: env.DB, id, f: { ...f, grain: "hour" }, dim: null, field: "score", ...more },
		metric,
	) as Promise<SeriesResult>;
const nonZero = (r: SeriesResult) => r.series[0].values.flatMap((v, i) => (v ? [[i, v]] : []));

test("hourly sessions across midnight: 48 buckets for 2 days, no gaps", async () => {
	const { id, key } = await newGame("Hourly sessions");
	const d1 = addDays(today, -4);
	const d2 = addDays(today, -3);
	// Two events of one session in the same day but different hours: a GROUP BY day would merge them into one row.
	await play(key, "install-h1", [
		{ type: "session_start", ts: at(d1, 23, 30) },
		{ type: "design", name: "tap", ts: at(d1, 23, 40), n: 7 },
	]);
	await play(key, "install-h2", [{ type: "session_start", ts: at(d2, 0, 15) }]);
	await play(key, "install-h3", [{ type: "session_start", ts: at(d2, 0, 45) }]);
	const r = await hourly(id, "sessions", { from: d1, to: d2 });
	assert.equal(r.grain, "hour");
	assert.equal(r.days.length, 48);
	assert.deepEqual([r.days[0], r.days[23], r.days[24], r.days[47]], [`${d1}T00`, `${d1}T23`, `${d2}T00`, `${d2}T23`]);
	assert.equal(r.series[0].values.length, 48);
	assert.deepEqual(nonZero(r), [
		[23, 1],
		[24, 2],
	]);
	assert.equal(r.series[0].values.filter((x) => x === 0).length, 46, "every other hour is a zero, not a gap");
	assert.equal(r.total, 3);
	// The same range by day is unchanged.
	const daily = (await runMetric({ db: env.DB, id, f: { from: d1, to: d2 }, dim: null }, "sessions")) as SeriesResult;
	assert.equal(daily.grain, "day");
	assert.deepEqual(daily.series[0].values, [1, 2]);
});

test("a 14-day hourly chart has 336 buckets, in UTC", async () => {
	const { id, key } = await newGame("Hourly 14 days");
	const to = addDays(today, -1);
	const from = addDays(to, -13);
	await play(key, "install-h14", [{ type: "session_start", ts: at(from, 0, 5) }]);
	const r = await hourly(id, "sessions", { from, to });
	assert.equal(r.days.length, 336);
	assert.equal(new Set(r.days).size, 336);
	assert.equal(r.series[0].values[0], 1);
	assert.equal(r.days.at(-1), `${to}T23`);
});

test("today's hourly chart stops at the current hour, so hours not yet lived don't pull the average down", async () => {
	const { id, key } = await newGame("Hourly today");
	await play(key, "install-ht", [{ type: "session_start", ts: Date.now() }]);
	const lived = () => new Date().getUTCHours() + 1;
	const before = lived();
	const dau = await hourly(id, "dau", { from: today, to: today });
	// The test may cross an hour: either count is right.
	const hours = [before, lived()];
	assert.ok(hours.includes(dau.days.length), `${dau.days.length} buckets at hour ${before - 1}`);
	assert.equal(dau.days.at(-1), `${today}T${String(dau.days.length - 1).padStart(2, "0")}`);
	assert.equal(dau.series[0].values.length, dau.days.length);
	assert.equal(dau.total, Math.round((1 / dau.days.length) * 10) / 10, "an average over the hours lived");
	// Earlier days keep all 24 hours.
	const yesterday = await hourly(id, "dau", { from: addDays(today, -1), to: today });
	assert.ok(yesterday.days.length - dau.days.length === 24);
});

test("an event on the edge of an hour or a day falls in the bucket it starts, by the hour and by the day", async () => {
	const { id, key } = await newGame("Edges");
	const from = addDays(today, -3);
	const to = addDays(today, -2);
	const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);
	await play(key, "install-e", [
		{ type: "design", name: "tap", ts: ms(from) - 1 }, // the last millisecond before the period
		{ type: "design", name: "tap", ts: ms(from) }, // its first millisecond
		{ type: "design", name: "tap", ts: ms(from) + HOUR - 1 }, // the last of hour 00
		{ type: "design", name: "tap", ts: ms(from) + HOUR }, // the first of hour 01
		{ type: "design", name: "tap", ts: ms(to) - 1 }, // the last of the first day
		{ type: "design", name: "tap", ts: ms(to) }, // the first of the second
		{ type: "design", name: "tap", ts: ms(addDays(to, 1)) - 1 }, // the period's last millisecond
		{ type: "design", name: "tap", ts: ms(addDays(to, 1)) }, // the first after it
	]);
	const f = { from, to };
	const counted = (await runMetric(
		{ db: env.DB, id, f: { ...f, grain: "hour" }, dim: null, event: "tap" },
		"event_count",
	)) as SeriesResult;
	assert.equal(counted.days.length, 48);
	assert.deepEqual(nonZero(counted), [
		[0, 2],
		[1, 1],
		[23, 1],
		[24, 1],
		[47, 1],
	]);
	const byDay = (await runMetric({ db: env.DB, id, f, dim: null, event: "tap" }, "event_count")) as SeriesResult;
	assert.deepEqual(byDay.series[0].values, [4, 2]);
});

test("by the hour, every additive hourly metric adds up to the same totals as by the day", async () => {
	const { id, key } = await newGame("Hours add up");
	const from = addDays(today, -3);
	const to = addDays(today, -2);
	const ms = (day: string, h = 0) => Date.parse(`${day}T00:00:00Z`) + h * HOUR;
	for (const [i, t] of [ms(from), ms(from, 13), ms(to) - 1, ms(to), ms(to, 23) + HOUR - 1].entries())
		await play(
			key,
			`install-sum-${i}`,
			[
				{ type: "session_start", ts: t },
				{ type: "business", name: "gems", value: 1.5 + i, currency: "USD", ts: t },
				{ type: "design", name: "tap", ts: t },
				{ type: "resource", name: "gold", status: "source", value: 5, ts: t },
				{ type: "resource", name: "gold", status: "sink", value: 2, ts: t },
				{ type: "ad", name: "banner", status: "show", ts: t },
				{ type: "error", name: "boom", status: "error", ts: t },
			],
			i % 2 ? "ios" : "windows",
		);
	const additive = METRICS.filter((m) => m.hourly && m.additive);
	assert.ok(additive.length >= 5, additive.map((m) => m.id).join());
	const sum = (r: SeriesResult) => r.series.reduce((n, s) => n + s.values.reduce<number>((m, v) => m + (v ?? 0), 0), 0);
	for (const m of additive) {
		const ask = { db: env.DB, id, dim: null, event: m.event === "custom" ? "tap" : null };
		const daily = (await runMetric({ ...ask, f: { from, to } }, m.id)) as SeriesResult;
		const hourlyR = (await runMetric({ ...ask, f: { from, to, grain: "hour" } }, m.id)) as SeriesResult;
		assert.ok(sum(daily) > 0, m.id);
		assert.equal(Math.round(sum(hourlyR) * 100) / 100, Math.round(sum(daily) * 100) / 100, m.id);
	}
});

test("a 15-day hourly request is refused with the reason", async () => {
	const { id } = await newGame("Too long for hours");
	await assert.rejects(hourly(id, "sessions", { from: addDays(today, -14), to: today }), /at most 14 days/);
	await hourly(id, "sessions", { from: addDays(today, -13), to: today });
});

test("retention refuses hourly, and so does every metric not flagged hourly", async () => {
	const { id } = await newGame("Retention by hour");
	for (const m of METRICS.filter((m) => !m.hourly))
		await assert.rejects(hourly(id, m.id, month), /can't be charted by the hour/, m.id);
	assert.deepEqual(
		METRICS.filter((m) => m.hourly).map((m) => m.id),
		[
			"dau",
			"new_installs",
			"sessions",
			"revenue",
			"transactions",
			"ad_impressions",
			"resource_earned",
			"resource_spent",
			"event_count",
			"errors",
		],
	);
});

test("hourly dau counts distinct installs per hour; new installs fall in the hour of their first event", async () => {
	const { id, key } = await newGame("Hourly installs");
	const day = addDays(today, -2);
	await play(key, "install-a", [
		{ type: "session_start", ts: at(day, 9, 10) },
		{ type: "design", name: "tap", ts: at(day, 9, 50) },
		{ type: "design", name: "tap", ts: at(day, 11, 5) },
	]);
	await play(key, "install-b", [{ type: "session_start", ts: at(day, 11, 30) }], "ios");
	const f = { from: day, to: day };
	const dau = await hourly(id, "dau", f);
	assert.deepEqual(nonZero(dau), [
		[9, 1],
		[11, 2],
	]);
	assert.equal(dau.totalLabel, "avg per hour");
	assert.deepEqual(nonZero(await hourly(id, "new_installs", f)), [
		[9, 1],
		[11, 1],
	]);
	// A breakdown and a segment work as they do by day.
	const byPlatform = await hourly(id, "new_installs", f, { dim: "platform" });
	assert.deepEqual(byPlatform.series.map((s) => s.key).sort(), ["ios", "windows"]);
	const ios = await hourly(id, "dau", f, {
		segment: { match: "all", rules: [{ kind: "attr", attr: "platform", op: "is", values: ["ios"] }] },
	});
	assert.deepEqual(nonZero(ios), [[11, 1]]);
});

test("every hourly metric runs by the hour with every breakdown", async () => {
	const { id, key } = await newGame("Hourly everything");
	const day = addDays(today, -1);
	await play(key, "install-all", [
		{ type: "session_start", ts: at(day, 3) },
		{ type: "business", name: "gems", value: 2.5, currency: "USD", ts: at(day, 3, 20) },
		{ type: "design", name: "tap", ts: at(day, 4) },
		{ type: "resource", name: "gold", status: "source", value: 5, ts: at(day, 5) },
		{ type: "resource", name: "gold", status: "sink", value: 2, ts: at(day, 5, 1) },
		{ type: "ad", name: "banner", status: "show", ts: at(day, 6) },
		{ type: "error", name: "boom", status: "error", ts: at(day, 7) },
	]);
	for (const m of METRICS.filter((m) => m.hourly)) {
		for (const dim of [null, ...(m.dims ?? [])]) {
			const r = await hourly(id, m.id, { from: day, to: day }, { dim });
			assert.equal(r.days.length, 24, `${m.id} by ${dim}`);
			assert.ok(
				r.series.every((s) => s.values.length === 24),
				`${m.id} by ${dim}`,
			);
		}
	}
	const revenue = await hourly(id, "revenue", { from: day, to: day });
	assert.equal(revenue.series[0].values[3], 2.5);
	assert.equal(revenue.total, 2.5);
});

// --- distributions

const spread = (g: { id: string; key: string }, metric: string, more: Record<string, unknown> = {}) =>
	runMetric({ db: env.DB, id: g.id, f: month, ...more }, metric) as Promise<HistogramResult>;
const sum = (h: HistogramResult) => h.bins.reduce((n, b) => n + b.n, 0);

test("session lengths 10..109 s give 20 linear bins summing to 100", async () => {
	const g = await newGame("Session lengths");
	const t = now - HOUR;
	for (let i = 10; i < 110; i++) await play(g.key, `install-s${i}`, [open(t), buy(t + i * 1000)]);
	const h = await spread(g, "session_length_dist");
	assert.equal(h.kind, "histogram");
	assert.equal(h.unit, "seconds");
	assert.equal(h.scale, "linear");
	assert.equal(h.n, 100);
	assert.equal(h.bins.length, 20);
	assert.equal(sum(h), 100, "values outside the 1st and 99th percentile land in the first and last bin");
	assert.equal(h.bins[0].from, 10);
	assert.equal(h.bins[19].to, 108);
	assert.equal(h.median, 59);
	assert.equal(h.p90, 99);
	for (let i = 1; i < 20; i++) assert.equal(h.bins[i].from, h.bins[i - 1].to, "the bins touch");
});

test("spend 0.99..99.99 uses log bins", async () => {
	const g = await newGame("Spend");
	const t = now - HOUR;
	for (let i = 0; i < 100; i++)
		await play(g.key, `install-p${i}`, [{ type: "business", value: 0.99 + i, currency: "USD", name: "pack", ts: t }]);
	// A second currency with bigger numbers must not leak in: the distribution is of the main currency.
	await play(g.key, "install-eur", [{ type: "business", value: 5, currency: "EUR", name: "pack", ts: t }]);
	const h = await spread(g, "spend_per_payer_dist");
	assert.equal(h.unit, "money");
	assert.equal(h.scale, "log");
	assert.equal(h.n, 100);
	assert.equal(h.bins.length, 20);
	assert.equal(sum(h), 100);
	const widths = h.bins.map((b) => b.to / b.from);
	assert.ok(
		widths.every((w) => Math.abs(w - widths[0]) < 0.05),
		"each log bin spans the same ratio",
	);
	assert.equal(h.median, 49.99);
	assert.equal((await spread(g, "spend_per_payer_dist", { event: "EUR" })).n, 1, "a currency can be asked for");
});

test("no data gives n 0 and no bins", async () => {
	const g = await newGame("Nothing");
	for (const m of [
		"session_length_dist",
		"sessions_per_install_dist",
		"playtime_per_install_dist",
		"spend_per_payer_dist",
	])
		assert.deepEqual(
			await spread(g, m),
			{
				kind: "histogram",
				unit: METRICS.find((d) => d.id === m)?.unit,
				bins: [],
				median: null,
				p90: null,
				n: 0,
				scale: "linear",
			},
			m,
		);
	assert.equal((await spread(g, "field_value_dist", { field: "score" })).n, 0);
	const none: Record<string, unknown> = { segment: { match: "all", rules: [{ kind: "spent", op: ">=", amount: 0 }] } };
	assert.equal((await spread(g, "event_value_dist", { event: "shop:*", ...none })).n, 0);
});

test("installs' sessions, playtime and stage attempts are counted per install, inside the period", async () => {
	const g = await newGame("Per install");
	const t = now - HOUR;
	const old = now - 40 * 24 * HOUR;
	await post(batch({ key: g.key, install: "install-a", session: "session-a1", events: [open(t), open(t + 4000)] }));
	await post(
		batch({ key: g.key, install: "install-a", session: "session-a2", events: [open(t + 10000), open(t + 16000)] }),
	);
	await post(batch({ key: g.key, install: "install-b", session: "session-b1", events: [open(t)] }));
	await post(
		batch({ key: g.key, install: "install-b", session: "session-b0", events: [open(old), open(old + 99000)] }),
	);
	const sessions = await spread(g, "sessions_per_install_dist");
	assert.equal(sessions.n, 2);
	assert.equal(sessions.median, 1, "install b has one session in the period (the old one is out)");
	assert.equal(sessions.p90, 2);
	const time = await spread(g, "playtime_per_install_dist");
	assert.equal(time.n, 2);
	assert.equal(time.p90, 10, "install a played 4 + 6 seconds");
	const stage = (name: string, status: string, ts: number) => ({ type: "progress", name, status, ts });
	await post(
		batch({
			key: g.key,
			install: "install-a",
			events: [stage("level-1", "start", t), stage("level-1", "start", t + 1), stage("level-2", "start", t + 2)],
		}),
	);
	await post(batch({ key: g.key, install: "install-b", events: [stage("level-1", "start", t)] }));
	const all = await spread(g, "attempts_per_stage_dist");
	assert.equal(all.n, 3, "a count for each install and stage");
	const one = await spread(g, "attempts_per_stage_dist", { event: "level-1" });
	assert.equal(one.n, 2);
	assert.equal(one.p90, 2);
	assert.equal((await spread(g, "attempts_per_stage_dist", { event: "level-*" })).n, 3, "a prefix works");
});

test("an event's value and a numeric field are read as numbers, and only numbers", async () => {
	const g = await newGame("Values");
	const t = now - HOUR;
	const score = (n: number, fields: Record<string, unknown>, value?: number) => ({
		type: "design",
		name: "round:end",
		ts: t,
		...(value === undefined ? {} : { value }),
		fields: { ...fields, score: n },
	});
	await play(g.key, "install-1", [score(10, {}, 5), score(20, {}, 7)]);
	await play(g.key, "install-2", [{ type: "design", name: "round:end", ts: t, fields: { score: "lots", "a.b": 3 } }]);
	const values = await spread(g, "event_value_dist", { event: "round:end" });
	assert.equal(values.n, 2, "events without a value are left out");
	assert.equal(values.median, 5);
	const field = await spread(g, "field_value_dist", { field: "score" });
	assert.equal(field.n, 2, "the text 'lots' is not a number");
	assert.equal(field.p90, 20);
	assert.equal((await spread(g, "field_value_dist", { field: "a.b" })).n, 1, "a dotted name is one key");
	assert.equal((await spread(g, "field_value_dist", { field: "nope" })).n, 0);
	for (const bad of [null, "", 'x"] OR 1=1 --', "a b", "x".repeat(65)])
		await assert.rejects(
			spread(g, "field_value_dist", { field: bad }),
			/field=<a field name>|field name/,
			`field ${JSON.stringify(bad)}`,
		);
	const viaApi = await api<HistogramResult>(`/games/${g.id}/metrics/field_value_dist?field=score`);
	assert.equal(viaApi.body.n, 2);
	assert.equal((await api(`/games/${g.id}/metrics/field_value_dist`)).status, 400);
	assert.equal((await api(`/games/${g.id}/metrics/field_value_dist?field=a%22b`)).status, 400);
});

test("a segment narrows a distribution", async () => {
	const g = await newGame("Narrowed");
	const t = now - HOUR;
	await play(g.key, "install-pay", [open(t), { type: "business", value: 3, currency: "USD", name: "x", ts: t + 5000 }]);
	await play(g.key, "install-free", [open(t), open(t + 1000)]);
	assert.equal((await spread(g, "session_length_dist")).n, 2);
	const payers = checkSegment({ match: "all", rules: [{ kind: "spent", op: ">=", amount: 0.01 }] });
	const only = await spread(g, "session_length_dist", { segment: payers });
	assert.equal(only.n, 1);
	assert.equal(only.median, 5);
});

test("a histogram sorts at most HISTOGRAM_ROW_LIMIT values and says so", async () => {
	const g = await newGame("Many values");
	const t = now - HOUR;
	await play(
		g.key,
		"install-many",
		Array.from({ length: 30 }, (_, i) => ({ type: "design", name: "tick", value: i + 1, ts: t })),
	);
	assert.equal(HISTOGRAM_ROW_LIMIT, 200_000);
	const c = { db: env.DB, id: g.id, f: month };
	const values = "SELECT value AS v FROM f WHERE type = 'design' AND value IS NOT NULL AND day BETWEEN :from AND :to";
	const whole = await histogram(c, "number", values);
	assert.equal(whole.n, 30);
	assert.equal(sum(whole), 30);
	assert.equal(whole.note, undefined);
	const cut = await histogram(c, "number", values, {}, 10);
	assert.equal(cut.n, 30, "the count is the true one");
	assert.equal(sum(cut), 10, "the bins hold the values used");
	assert.match(cut.note ?? "", /first 10 of 30 values/);
});

test("values below the 1st percentile fall in the first bin and above the 99th in the last, which start and end there", async () => {
	const g = await newGame("Edge bins");
	const t = now - HOUR;
	// 200 values, so the nearest-rank 1st percentile is the second smallest: -1000 lies below it, 1198 and 1199 above
	// the 99th (1197).
	const values = [-1000, ...Array.from({ length: 199 }, (_, i) => 1001 + i)];
	for (let at = 0; at < values.length; at += 100)
		await play(
			g.key,
			`install-edge${at}`,
			values.slice(at, at + 100).map((v) => ({ type: "design", name: "tick", value: v, ts: t })),
		);
	const c = { db: env.DB, id: g.id, f: month };
	const h = await histogram(
		c,
		"number",
		"SELECT value AS v FROM f WHERE type = 'design' AND value IS NOT NULL AND day BETWEEN :from AND :to",
	);
	assert.equal(h.scale, "linear");
	assert.equal(h.bins.length, 20);
	assert.equal(sum(h), 200, "every value is in a bin");
	// The bins run from p1 to p99 (width 9.8): the first holds 1001..1010 and -1000; the last 1188..1197, 1198 and 1199.
	assert.deepEqual(h.bins[0], { from: 1001, to: 1011, n: 11 });
	assert.deepEqual(h.bins[19], { from: 1187, to: 1197, n: 12 });
});

test("every value equal gives one bin", async () => {
	const g = await newGame("Same");
	const t = now - HOUR;
	for (let i = 0; i < 3; i++) await play(g.key, `install-q${i}`, [open(t), buy(t + 7000)]);
	const h = await spread(g, "session_length_dist");
	assert.deepEqual(h.bins, [{ from: 7, to: 7, n: 3 }]);
	assert.equal(h.median, 7);
});

test("counts get whole-number bins: attempts 1..3 give exactly 3 bins labelled 1, 2 and 3", async () => {
	const g = await newGame("Attempts");
	const t = now - HOUR;
	const starts = (k: number) =>
		Array.from({ length: k }, (_, i) => ({ type: "progress", name: "level-1", status: "start", ts: t + i }));
	for (const [i, k] of [1, 1, 2, 3].entries()) await play(g.key, `install-w${i}`, starts(k));
	const h = await spread(g, "attempts_per_stage_dist");
	assert.deepEqual(h.bins, [
		{ from: 1, to: 2, n: 2 },
		{ from: 2, to: 3, n: 1 },
		{ from: 3, to: 4, n: 1 },
	]);
});

test("a count spanning more than 20 whole numbers gets bins a whole number wide", async () => {
	const g = await newGame("Many attempts");
	const t = now - HOUR;
	for (let k = 1; k <= 45; k++)
		await play(
			g.key,
			`install-x${k}`,
			Array.from({ length: k }, (_, i) => ({ type: "progress", name: "level-1", status: "start", ts: t + i })),
		);
	const h = await spread(g, "attempts_per_stage_dist");
	assert.equal(h.bins.length, 15);
	assert.ok(h.bins.every((b) => b.to - b.from === 3 && Number.isInteger(b.from)));
	assert.equal(h.bins[0].from, 1);
	assert.equal(sum(h), 45);
});

// --- feature matrix

const matrix = (g: { id: string }, more: Record<string, unknown> = {}) =>
	runMetric({ db: env.DB, id: g.id, f: month, ...more }, "feature_matrix") as Promise<ScatterResult>;
const tap = (name: string, ts: number) => ({ type: "design", name, ts });

test("reach and frequency per custom event", async () => {
	const g = await newGame("Feature matrix");
	const t = now - HOUR;
	// Four active installs; two opened the shop three times each, on one day.
	for (const i of ["a", "b"]) await play(g.key, `install-m${i}`, [open(t), open(t + 1000), open(t + 2000)]);
	for (const i of ["c", "d"]) await play(g.key, `install-m${i}`, [tap("menu:open", t)]);
	const r = await matrix(g);
	assert.equal(r.kind, "scatter");
	assert.deepEqual(r.x, { label: "Reach", unit: "percent" });
	assert.deepEqual(r.y, { label: "Frequency", unit: "number" });
	assert.deepEqual(
		r.points.find((p) => p.key === "shop:open"),
		{ key: "shop:open", x: 50, y: 3, n: 2 },
	);
	assert.deepEqual(
		r.points.find((p) => p.key === "menu:open"),
		{ key: "menu:open", x: 50, y: 1, n: 2 },
	);
	assert.equal(r.note, undefined);
});

test("frequency is per active day of the installs that did the event, not only the days they did it", async () => {
	const g = await newGame("Matrix days");
	// One install, active on two days, opened the shop 4 times on the first: 4 / 2 active days.
	await play(g.key, "install-md", [
		...[0, 1, 2, 3].map((i) => open(now - 30 * HOUR + i * 1000)),
		tap("menu:open", now - HOUR),
	]);
	const r = await matrix(g);
	assert.deepEqual(
		r.points.find((p) => p.key === "shop:open"),
		{ key: "shop:open", x: 100, y: 2, n: 1 },
	);
});

test("the feature matrix reads the period, the segment and the event prefix, and counts only custom events", async () => {
	const g = await newGame("Matrix narrowed");
	const t = now - HOUR;
	await play(g.key, "install-mp", [
		open(t),
		buy(t + 1000),
		{ type: "business", value: 3, currency: "USD", name: "x", ts: t + 2000 },
	]);
	await play(g.key, "install-mf", [open(t), tap("menu:open", t + 1000)]);
	await play(g.key, "install-mo", [open(now - 60 * 24 * HOUR)]);
	const all = await matrix(g);
	assert.deepEqual(all.points.map((p) => p.key).sort(), ["menu:open", "shop:buy", "shop:open"]);
	assert.equal(all.points.find((p) => p.key === "shop:open")?.x, 100, "the old install is outside the period");
	const shop = await matrix(g, { event: "shop:*" });
	assert.deepEqual(shop.points.map((p) => p.key).sort(), ["shop:buy", "shop:open"]);
	assert.equal(
		shop.points.find((p) => p.key === "shop:buy")?.x,
		50,
		"reach is of all active installs, not of those with a match",
	);
	assert.deepEqual(
		(await matrix(g, { event: "shop:open" })).points.map((p) => p.key),
		["shop:open"],
	);
	assert.deepEqual((await matrix(g, { event: "s%" })).points, [], "a % is a character, not a wildcard");
	const payers = checkSegment({ match: "all", rules: [{ kind: "spent", op: ">=", amount: 0.01 }] });
	const only = await matrix(g, { segment: payers });
	assert.equal(only.points.find((p) => p.key === "shop:open")?.x, 100);
	assert.equal(
		only.points.find((p) => p.key === "menu:open"),
		undefined,
	);
});

test("a game with no custom events has an empty matrix", async () => {
	const g = await newGame("Matrix empty");
	assert.deepEqual(await matrix(g), {
		kind: "scatter",
		points: [],
		x: { label: "Reach", unit: "percent" },
		y: { label: "Frequency", unit: "number" },
	});
});

test("the feature matrix keeps the most reached events and says there were more", async () => {
	const g = await newGame("Matrix many");
	const t = now - HOUR;
	await play(g.key, "install-n1", [tap("e1", t), tap("e2", t), tap("e3", t)]);
	await play(g.key, "install-n2", [tap("e1", t), tap("e2", t)]);
	assert.equal(SCATTER_LIMIT, 50);
	const c = { db: env.DB, id: g.id, f: month };
	const r = await featureMatrix(c, 2);
	assert.deepEqual(
		r.points.map((p) => p.key),
		["e1", "e2"],
	);
	assert.match(r.note ?? "", /2 most reached/);
	assert.equal((await featureMatrix(c, 3)).note, undefined);
});

test("custom event count by field hero", async () => {
	const g = await newGame("By field");
	const t = now - HOUR;
	const pick = (hero: unknown) => ({ type: "design", name: "round:end", ts: t, fields: { hero } });
	await play(g.key, "install-1", [pick("ada"), pick("ada"), pick("bo"), pick(7), pick(7.5)]);
	await play(g.key, "install-2", [{ type: "design", name: "round:end", ts: t, fields: { other: 1 } }, pick("ada")]);
	await play(g.key, "install-3", [
		{ type: "design", name: "round:end", ts: t },
		{ type: "design", name: "other", ts: t },
	]);
	const by = async (metric: string, more: Record<string, unknown> = {}) =>
		Object.fromEntries(
			(
				(await runMetric(
					{ db: env.DB, id: g.id, f: month, dim: "field", field: "hero", event: "round:end", ...more },
					metric,
				)) as SeriesResult
			).series.map((s) => [s.key, s.values.reduce<number>((n, v) => n + (v ?? 0), 0)]),
		);
	assert.deepEqual(await by("event_count"), { ada: 3, bo: 1, "7": 1, "7.5": 1, none: 2 });
	assert.deepEqual(await by("event_installs"), { ada: 2, bo: 1, "7": 1, "7.5": 1, none: 2 });
	// A segment still narrows: install-3 is the only install that did "other".
	const other = checkSegment({ match: "all", rules: [{ kind: "did", event: { type: "design", name: "other" } }] });
	assert.deepEqual(await by("event_count", { segment: other }), { none: 1 });
	// So do the filters.
	assert.deepEqual(await by("event_count", { f: { ...month, platform: "mac" } }), { all: 0 });
	// A dotted key is one key.
	await play(g.key, "install-4", [{ type: "design", name: "round:end", ts: t, fields: { "a.b": "x" } }]);
	assert.deepEqual(await by("event_count", { field: "a.b" }), { x: 1, none: 8 });
	// Every metric the catalogue lets a field split runs.
	const split = METRICS.filter((m) => m.dims?.includes("field"));
	assert.equal(split.length, 14);
	for (const m of split)
		await runMetric(
			{ db: env.DB, id: g.id, f: month, dim: "field", field: "hero", event: m.event === "custom" ? "round:end" : null },
			m.id,
		);
});

test("a field breakdown shows at most the usual number of groups, and needs a field name", async () => {
	const g = await newGame("Many heroes");
	const t = now - HOUR;
	await play(
		g.key,
		"install-1",
		Array.from({ length: 12 }, (_, i) => ({ type: "design", name: "pick", ts: t, fields: { hero: `h${i}` } })),
	);
	const r = (await runMetric(
		{ db: env.DB, id: g.id, f: month, dim: "field", field: "hero", event: "pick" },
		"event_count",
	)) as SeriesResult;
	assert.equal(r.series.length, 8, "seven groups and Other");
	for (const bad of [null, "", "a b", 'x"] OR 1=1 --', 'a"b', "a\\b", "$.x", "$", "x'y", "x".repeat(65)])
		await assert.rejects(
			runMetric({ db: env.DB, id: g.id, f: month, dim: "field", field: bad, event: "pick" }, "event_count"),
			/field name/,
			`field ${JSON.stringify(bad)}`,
		);
	assert.equal((await api(`/games/${g.id}/metrics/event_count?dim=field&event=pick`)).status, 400);
	assert.equal((await api(`/games/${g.id}/metrics/event_count?dim=field&field=a%22b&event=pick`)).status, 400);
	assert.equal((await api(`/games/${g.id}/metrics/event_count?dim=field&field=hero&event=pick`)).status, 200);
	// Without dim=field, field= is ignored.
	assert.equal((await api(`/games/${g.id}/metrics/event_count?field=hero&event=pick`)).status, 200);
	assert.equal(
		(await api(`/games/${g.id}/metrics/dau?dim=field&field=hero`)).status,
		400,
		"dau has no field breakdown",
	);
});

test("a field key with a quote is refused before SQL", async () => {
	const g = await newGame("Quoted key");
	const seen: string[] = [];
	// A D1 that records the SQL it is asked to prepare (cast through unknown: projectQuery uses only prepare).
	const db = {
		prepare: (sql: string) => {
			seen.push(sql);
			return env.DB.prepare(sql);
		},
	} as unknown as D1Database;
	for (const field of ['a"b', "a'b", "a\\b", '$."x"', "a b"])
		await assert.rejects(runMetric({ db, id: g.id, f: month, dim: "field", field }, "event_count"), /field name/);
	assert.equal(seen.length, 0, "no statement was prepared");
	await runMetric({ db, id: g.id, f: month, dim: "field", field: "hero" }, "event_count");
	assert.ok(seen.length > 0 && seen.every((s) => !s.includes("hero")), "the key is bound, never in the SQL text");
});

test("meta lists the field keys seen per event name in the last 30 days, at most 50", async () => {
	const g = await newGame("Field keys");
	const t = now - HOUR;
	await play(g.key, "install-1", [
		{ type: "design", name: "round:end", ts: t, fields: { hero: "ada", score: 3 } },
		{ type: "design", name: "round:end", ts: t, fields: { hero: "bo" } },
		{ type: "design", name: "shop:buy", ts: t, fields: { sku: "x" } },
	]);
	// Ingest refuses events older than 30 days, so a stale row is put in directly.
	await env.DB.prepare(
		`INSERT INTO events (project_id, install_id, session_id, platform, runtime, version, type, name, fields, n, ts, day)
     VALUES (?, 'i', 's', 'windows', 'app', '1', 'design', 'old', '{"stale":1}', 0, ?, ?)`,
	)
		.bind(g.id, now - 40 * 24 * HOUR, addDays(today, -40))
		.run();
	const fields = (await api<Game>(`/games/${g.id}`)).body.meta.fields;
	assert.deepEqual(fields["round:end"], ["hero", "score"]);
	assert.deepEqual(fields["shop:buy"], ["sku"]);
	assert.ok((await api<Game>(`/games/${g.id}`)).body.meta.events.includes("old"), "the old event was stored");
	assert.equal(fields.old, undefined, "older than 30 days");
	for (let b = 0; b < 4; b++)
		await play(
			g.key,
			`install-wide${b}`,
			Array.from({ length: 15 }, (_, i) => ({
				type: "design",
				name: "wide",
				ts: t,
				fields: { [`k${b * 15 + i}`]: 1 },
			})),
		);
	const after = (await api<Game>(`/games/${g.id}`)).body.meta.fields;
	assert.equal(Object.values(after).flat().length, 50);
});

test("events named like an object's own keys (constructor, __proto__, toString) list their field keys too", async () => {
	const g = await newGame("Odd names");
	const t = now - HOUR;
	await play(g.key, "install-odd", [
		{ type: "design", name: "constructor", ts: t, fields: { hero: "ada" } },
		{ type: "design", name: "__proto__", ts: t, fields: { lane: 2 } },
		{ type: "design", name: "toString", ts: t, fields: { sku: "x" } },
	]);
	const res = await api<Game>(`/games/${g.id}`);
	assert.equal(res.status, 200);
	const fields = res.body.meta.fields;
	assert.ok(Object.hasOwn(fields, "__proto__"), "an own key, not the object's prototype");
	assert.deepEqual(
		["constructor", "__proto__", "toString"].map((name) => Reflect.get(fields, name)),
		[["hero"], ["lane"], ["sku"]],
	);
});

test("a metric id that is one of an object's own keys is unknown", async () => {
	for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
		const res = await api<{ error: string }>(`/games/A/metrics/${id}`);
		assert.equal(res.status, 400, id);
		assert.match(res.body.error, /Unknown metric/);
	}
});

test("a field with 500 distinct values returns at most days x 8 rows, and the totals still add up", async () => {
	const g = await newGame("Player ids");
	for (let b = 0; b < 5; b++)
		await play(
			g.key,
			`install-ids${b}`,
			Array.from({ length: 100 }, (_, i) => ({
				type: "design",
				name: "tick",
				ts: now - (i % 3) * 24 * HOUR - HOUR,
				fields: { player: `p${b * 100 + i}` },
			})),
		);
	// A D1 that records how many rows each statement returns (cast through unknown: projectQuery uses only
	// prepare, bind and all).
	const returned: number[] = [];
	const db = {
		prepare: (sql: string) => ({
			bind: (...args: unknown[]) => ({
				all: async () => {
					const r = await env.DB.prepare(sql)
						.bind(...args)
						.all();
					returned.push(r.results.length);
					return r;
				},
			}),
		}),
	} as unknown as D1Database;
	const run = (dim: Dim | null) =>
		runMetric({ db, id: g.id, f: month, dim, field: "player", event: "tick" }, "event_count") as Promise<SeriesResult>;
	const split = await run("field");
	assert.ok(Math.max(...returned) <= 3 * 8, `${Math.max(...returned)} rows came back`);
	assert.equal(split.series.length, 8);
	assert.ok(split.series.some((s) => s.key === "Other"));
	assert.equal(split.total, (await run(null)).total, "the groups add up to the unsplit metric");
	assert.equal(split.series.at(-1)?.key, "Other", "Other is last, whatever its size");
});

test("win rate by field folds the same values into Other in both of its halves", async () => {
	const g = await newGame("Win rate halves");
	const t = now - HOUR;
	const stage = (status: string, diff: string) => ({
		type: "progress",
		name: "level-1",
		status,
		ts: t,
		fields: { diff },
	});
	// Seven difficulties are only ever failed (10 times each); five are won 3 times each. Ranked by its own rows, the
	// completions would keep the five; ranked as the attempts are, they fold into Other with the attempts they won.
	await play(
		g.key,
		"install-hard",
		Array.from({ length: 70 }, (_, i) => stage("fail", `hard${i % 7}`)),
	);
	await play(
		g.key,
		"install-easy",
		Array.from({ length: 15 }, (_, i) => stage("complete", `easy${i % 5}`)),
	);
	const run = (dim: Dim | null) =>
		runMetric({ db: env.DB, id: g.id, f: month, dim, field: "diff" }, "win_rate") as Promise<SeriesResult>;
	const split = await run("field");
	const at = (key: string) => split.series.find((s) => s.key === key)?.values.find((v) => v !== null);
	assert.deepEqual(split.series.map((s) => s.key).sort(), [
		"Other",
		...Array.from({ length: 7 }, (_, i) => `hard${i}`),
	]);
	assert.equal(at("Other"), 100, "the five won difficulties: won and attempted in the same group");
	assert.equal(at("hard0"), 0);
	assert.equal(split.total, (await run(null)).total, "and overall as without the split");
});

test("a field breakdown keeps the values with the largest total, not the most rows", async () => {
	const g = await newGame("Whale");
	const t = now - HOUR;
	const buy = (offer: string, value: number) => ({
		type: "business",
		name: "pack",
		value,
		currency: "USD",
		ts: t,
		fields: { offer },
	});
	await play(g.key, "install-1", [
		...Array.from({ length: 8 }, (_, i) => [buy(`cheap${i}`, 1), buy(`cheap${i}`, 1), buy(`cheap${i}`, 1)]).flat(),
		buy("whale", 500),
	]);
	const by = async (metric: string) => {
		const r = (await runMetric(
			{ db: env.DB, id: g.id, f: month, dim: "field", field: "offer" },
			metric,
		)) as SeriesResult;
		return Object.fromEntries(r.series.map((s) => [s.key, s.values.reduce<number>((n, v) => n + (v ?? 0), 0)]));
	};
	const revenue = await by("revenue");
	assert.equal(revenue.whale, 500, "the $500 offer, bought once, keeps its own group");
	assert.equal(revenue.Other, 6, "two $3 offers are folded");
	assert.equal(Object.keys(revenue).length, 8);
	const count = await by("transactions");
	assert.equal(count.whale, undefined, "by purchases the whale is one of the least bought");
	assert.equal(count.Other, 4, "the whale and the offer that sorts last");
});

test("a boolean field splits as true and false", async () => {
	const g = await newGame("Booleans");
	const t = now - HOUR;
	await play(g.key, "install-1", [
		{ type: "design", name: "won", ts: t, fields: { hard: true } },
		{ type: "design", name: "won", ts: t, fields: { hard: false } },
		{ type: "design", name: "won", ts: t, fields: { hard: false } },
	]);
	const r = (await runMetric(
		{ db: env.DB, id: g.id, f: month, dim: "field", field: "hard", event: "won" },
		"event_count",
	)) as SeriesResult;
	assert.deepEqual(r.series.map((s) => s.key).sort(), ["false", "true"]);
});

test("the field keys come from the newest events only", async () => {
	const g = await newGame("Sampled keys");
	const t = now - 2 * HOUR;
	await play(
		g.key,
		"install-old",
		Array.from({ length: 5 }, (_, i) => ({ type: "design", name: "tick", ts: t, fields: { old: i } })),
	);
	await play(
		g.key,
		"install-new",
		Array.from({ length: 5 }, (_, i) => ({ type: "design", name: "tick", ts: t + 60000 + i, fields: { fresh: i } })),
	);
	assert.deepEqual(await fieldKeys(env.DB, g.id), { tick: ["fresh", "old"] });
	assert.deepEqual(await fieldKeys(env.DB, g.id, 5), { tick: ["fresh"] }, "five events read, the newest");
	assert.equal(typeof FIELD_KEYS_SAMPLE, "number");
});

test("the field keys read only events that carry fields, on their own index", async () => {
	// meta() runs on every game open: with few field events, walking the ts index would read 30 days of everything.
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
	await fieldKeys(db, "A");
	assert.equal(seen.length, 1);
	const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${seen[0].sql}`)
		.bind(...seen[0].args)
		.all<{ detail: string }>();
	const lines = plan.results.map((r) => r.detail);
	assert.ok(
		lines.some((l) => /SEARCH events USING INDEX events_with_fields \(project_id=\? AND ts>\?\)/.test(l)),
		lines.join("\n"),
	);
});

// --- error groups

const failure = (name: string, ts: number, detail: string | null = "at spawn (game.js:1:2)") => ({
	type: "error",
	name,
	status: "error",
	detail,
	ts,
});

test("two messages with one fingerprint are one group", async () => {
	const g = await newGame("Grouped errors");
	const t = now - 3000; // today, also just after midnight: the sparkline's last day is read below
	await play(g.key, "install-1", [failure("Boss 12 crashed", t), failure("Boss 99 crashed", t + 1000)]);
	await play(g.key, "install-2", [failure("Boss 7 crashed", t + 2000)]);
	await play(g.key, "install-2", [failure("Menu failed", t, "at menu (menu.js:3:4)")]);
	const groups = await errorGroups({ db: env.DB, id: g.id, f: month });
	assert.equal(groups.length, 2);
	const boss = groups[0];
	assert.equal(boss.events, 3);
	assert.equal(boss.installs, 2);
	assert.match(boss.id, ERROR_ID);
	assert.equal(boss.message, "Boss 7 crashed", "the newest message stands for the group");
	assert.equal(boss.spark.length, 14);
	assert.equal(boss.spark.at(-1), 3);
	const detail = await errorGroup({ db: env.DB, id: g.id, f: month }, boss.id);
	assert.equal(detail?.stacks.length, 3);
	assert.equal(detail?.stacks[0].detail, "at spawn (game.js:1:2)");
});

test("a group's first version is the earliest it was seen in, even past the 20 versions it lists", async () => {
	const g = await newGame("Many versions");
	const t = now - HOUR;
	// 21 versions, oldest first: the list keeps the 20 seen last, which leaves out 1.0.0.
	for (let i = 0; i <= 20; i++)
		await post(
			batch(
				{ key: g.key, install: "install-1", session: `session-v${i}`, version: `1.0.${i}` },
				{ ...failure("Boom", t + i * 1000), status: undefined },
			),
		);
	const [group] = await errorGroups({ db: env.DB, id: g.id, f: month });
	assert.equal(group.versions.length, 20);
	assert.ok(!group.versions.some((v) => v.version === "1.0.0"));
	assert.deepEqual([group.first_version, group.last_version], ["1.0.0", "1.0.20"]);
});

test("every read of one group is a range on its own index, bounded in time", async () => {
	const g = await newGame("Planned reads");
	await play(g.key, "install-1", [failure("Boom", now - HOUR)]);
	const [group] = await errorGroups({ db: env.DB, id: g.id, f: month });
	// The database as the code sees it, writing down each statement and its values.
	const seen: { sql: string; args: unknown[] }[] = [];
	const real = env.DB;
	const spy = new Proxy(real, {
		get(target, key) {
			const value = Reflect.get(target, key);
			if (key !== "prepare") return typeof value === "function" ? value.bind(target) : value;
			return (sql: string) =>
				new Proxy(target.prepare(sql), {
					get(statement, k) {
						const v = Reflect.get(statement, k);
						if (k !== "bind") return typeof v === "function" ? v.bind(statement) : v;
						return (...args: unknown[]) => {
							seen.push({ sql, args });
							return statement.bind(...args);
						};
					},
				});
		},
	});
	await errorGroup({ db: spy, id: g.id, f: month }, group.id);
	const reads = seen.filter((s) => /fp = \?\d/.test(s.sql));
	assert.ok(reads.length >= 5, `${reads.length} reads of the group`);
	for (const r of reads) {
		const plan = await real
			.prepare(`EXPLAIN QUERY PLAN ${r.sql}`)
			.bind(...r.args)
			.all<{ detail: string }>();
		const details = plan.results.map((p) => p.detail);
		assert.ok(
			details.some((d) => /events_by_fp \(project_id=\? AND fp=\? AND ts>\? AND ts<\?\)/.test(d)),
			details.join(" | "),
		);
	}
});

test("an error from before fingerprints groups by name under an id a route can carry", async () => {
	const g = await newGame("Old errors");
	const row = (version: string) => ({
		install_id: "install-1",
		session_id: "session-1",
		platform: "windows",
		runtime: "browser",
		version,
		type: "error",
		name: "Legacy <b>boom</b>",
		status: "error",
		value: null,
		item: null,
		currency: null,
		fields: null,
		detail: null,
		fp: null,
		country: null,
		ts: now - HOUR,
		day: today,
	});
	await append(env.DB, g.id, [row("1.0.0"), row("1.0.1")]);
	const c = { db: env.DB, id: g.id, f: month };
	const [group] = await errorGroups(c);
	assert.match(group.id, /^n_[0-9a-f]{16}$/);
	assert.equal(group.message, "Legacy <b>boom</b>");
	assert.equal(group.events, 2);
	assert.equal((await errorGroup(c, group.id))?.message, group.message);
	assert.equal(await errorGroup(c, "n_0000000000000000"), null);
	assert.equal(await errorGroup(c, "0123456789abcdef"), null);
	for (const bad of ["", "placeholder", "' OR 1=1 --", "n_", "0123456789ABCDEF", "constructor", "__proto__"])
		assert.equal(await errorGroup(c, bad), null, bad);
});

// --- A/B results

test("experiment results count each variant's installs from assignment to the day the test stopped", async () => {
	const { id } = (await api<Created>("/games", { method: "POST", body: { name: "Split" } })).body;
	const start = addDays(today, -3),
		stop = addDays(today, -1);
	const ev = (install: string, session: string, day: string, type: string, more: Partial<EventRow> = {}): EventRow => ({
		install_id: install,
		session_id: session,
		platform: "web",
		runtime: "browser",
		version: "1.0.0",
		type,
		name: null,
		status: null,
		value: null,
		item: null,
		currency: null,
		fields: null,
		detail: null,
		fp: null,
		country: null,
		ts: Date.parse(day) + 1000,
		day,
		...more,
	});
	await append(
		env.DB,
		id,
		[
			// install-a1: a session with an error and a purchase, then a clean one the next day with two stages done.
			ev("install-a1", "s1", start, "session_start"),
			ev("install-a1", "s1", start, "error", { name: "boom", status: "error" }),
			ev("install-a1", "s1", start, "business", { name: "pack", value: 2, currency: "USD" }),
			ev("install-a1", "s2", addDays(start, 1), "progress", { name: "l1", status: "complete" }),
			ev("install-a1", "s2", addDays(start, 1), "progress", { name: "l2", status: "complete" }),
			// After the test stopped: not counted.
			ev("install-a1", "s9", today, "business", { name: "pack", value: 100, currency: "USD" }),
			// A warning doesn't spoil a session.
			ev("install-a2", "s3", start, "error", { name: "meh", status: "warning" }),
			ev("install-a2", "s3", start, "progress", { name: "l1", status: "complete" }),
			ev("install-a2", "s3", start, "design", { name: "shop:buy" }),
			// Before its assignment: not counted.
			ev("install-b1", "s4", addDays(start, -1), "business", { name: "pack", value: 5, currency: "USD" }),
		],
		[
			{ experiment: "split", install_id: "install-a1", variant: "control", day: start },
			{ experiment: "split", install_id: "install-a2", variant: "control", day: start },
			{ experiment: "split", install_id: "install-b1", variant: "b", day: start },
			{ experiment: "split", install_id: "install-x1", variant: "renamed", day: start },
		],
	);
	const experiment = {
		id: "split",
		goal: "shop:*",
		variants: [
			{ name: "control", weight: 1 },
			{ name: "b", weight: 1 },
			{ name: "c", weight: 2 },
		],
		stopped_at: Date.parse(stop) + 3600000,
	};
	const rows = await experimentResults(env.DB, id, experiment);
	assert.deepEqual(rows, [
		{
			variant: "control",
			weight: 1,
			installs: 2,
			d1: { n: 1, of: 2 },
			d7: { n: 0, of: 0 },
			goal: { n: 1, of: 2 },
			payers: { n: 1, of: 2 },
			error_free: { n: 2, of: 3 },
			sessions_per_install: 1.5,
			revenue_per_install: 1,
			stages_per_install: 1.5,
			revenue: 2,
			revenue_sq: 4,
			completes: 3,
			completes_sq: 5,
		},
		{
			variant: "b",
			weight: 1,
			installs: 1,
			d1: { n: 0, of: 1 },
			d7: { n: 0, of: 0 },
			goal: { n: 0, of: 1 },
			payers: { n: 0, of: 1 },
			error_free: { n: 0, of: 0 },
			sessions_per_install: 0,
			revenue_per_install: 0,
			stages_per_install: 0,
			revenue: 0,
			revenue_sq: 0,
			completes: 0,
			completes_sq: 0,
		},
		{
			variant: "c",
			weight: 2,
			installs: 0,
			d1: { n: 0, of: 0 },
			d7: { n: 0, of: 0 },
			goal: { n: 0, of: 0 },
			payers: { n: 0, of: 0 },
			error_free: { n: 0, of: 0 },
			sessions_per_install: 0,
			revenue_per_install: 0,
			stages_per_install: 0,
			revenue: 0,
			revenue_sq: 0,
			completes: 0,
			completes_sq: 0,
		},
	]);
	// While it runs, today counts.
	const [running] = await experimentResults(env.DB, id, { ...experiment, stopped_at: null });
	assert.deepEqual([running.revenue, running.revenue_sq, running.error_free], [102, 10404, { n: 3, of: 4 }]);
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Split" } });
});

// An install's day 1 is the day after it joined: while the test runs, yesterday's installs are still in their day 1
// (today), so they aren't counted yet. Day 7 likewise. A stopped test counts up to the day it stopped.
test("a running experiment counts day 1 and day 7 only for installs whose day is over", async () => {
	const { id } = (await api<Created>("/games", { method: "POST", body: { name: "Day One" } })).body;
	const ev = (install: string, day: string): EventRow => ({
		install_id: install,
		session_id: `${install}-${day}`,
		platform: "web",
		runtime: "browser",
		version: "1.0.0",
		type: "session_start",
		name: null,
		status: null,
		value: null,
		item: null,
		currency: null,
		fields: null,
		detail: null,
		fp: null,
		country: null,
		ts: Date.parse(day) + 1000,
		day,
	});
	// Each joined, and came back on its day 1 or 7 if that day is over.
	const joined: [string, number][] = [
		["day1-over", -2],
		["day1-today", -1],
		["day7-over", -8],
		["day7-today", -7],
	];
	await append(
		env.DB,
		id,
		[
			...joined.map(([install, ago]) => ev(install, addDays(today, ago))),
			ev("day1-over", addDays(today, -1)),
			ev("day7-over", addDays(today, -1)),
		],
		joined.map(([install, ago]) => ({
			experiment: "late",
			install_id: install,
			variant: "a",
			day: addDays(today, ago),
		})),
	);
	const experiment = { id: "late", goal: null, variants: [{ name: "a", weight: 1 }], stopped_at: null };
	const [running] = await experimentResults(env.DB, id, experiment);
	assert.deepEqual(running.d1, { n: 1, of: 3 }, "day1-today isn't counted yet");
	assert.deepEqual(running.d7, { n: 1, of: 1 }, "nor day7-today");
	const [stopped] = await experimentResults(env.DB, id, { ...experiment, stopped_at: Date.parse(today) + 3600000 });
	assert.deepEqual(stopped.d1, { n: 1, of: 4 }, "a stopped test counts up to its stop day");
	assert.deepEqual(stopped.d7, { n: 1, of: 2 });
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Day One" } });
});

// --- revenue in one reporting currency (src/fx.ts): each purchase at the ECB rate of its day, or the latest before it

const FX_DAYS: Filters = { from: "2026-11-27", to: "2026-11-30" }; // Friday to Monday, the rates in ecb-hist-90d.xml
async function withRates(t: TestContext) {
	await env.DB.prepare("DELETE FROM fx_rates").run();
	await storeRates(env.DB, parseEcb(readFileSync("test/fixtures/ecb-hist-90d.xml", "utf8")));
	t.after(async () => {
		await env.DB.prepare("DELETE FROM fx_rates").run();
		await putSetting(env.DB, CURRENCY_SETTING, null);
	});
}
/** A game whose purchases are [install, day, currency, value, item]: one purchase each, on that day at noon. */
async function bought(name: string, purchases: [string, string, string, number, string?][]) {
	const g = await newGame(name);
	await append(
		env.DB,
		g.id,
		purchases.map(([install, day, currency, value, item]) => ({
			install_id: install,
			session_id: `s-${install}-${day}`,
			platform: "windows",
			runtime: "browser",
			version: "1.0.0",
			type: "business",
			name: item ?? "pack",
			status: null,
			value,
			item: null,
			currency,
			fields: null,
			detail: null,
			fp: null,
			country: null,
			ts: Date.parse(`${day}T12:00:00Z`),
			day,
		})),
	);
	return g;
}
const inCurrency = (id: string, metric: string, reporting: string | null, more: Partial<Ctx> = {}) =>
	runMetric({ db: env.DB, id, f: FX_DAYS, reporting, ...more }, metric);

test("revenue on a weekend uses Friday's rate, never zero", async (t) => {
	await withRates(t);
	const g = await bought("Weekend rates", [
		["fx-e1", "2026-11-27", "EUR", 3],
		["fx-u1", "2026-11-28", "USD", 10],
		["fx-u2", "2026-11-29", "USD", 5],
		["fx-u3", "2026-11-30", "USD", 2],
	]);
	const eur = (await inCurrency(g.id, "revenue", "EUR")) as SeriesResult;
	assert.deepEqual(eur.days, ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"]);
	// USD is 1.25 a euro on Friday and 1.00 on Monday: Saturday and Sunday are at Friday's.
	assert.deepEqual(eur.series[0].values, [3, 8, 4, 2]);
	assert.equal(eur.total, 17);
	assert.equal(eur.note, undefined);
	const gbp = (await inCurrency(g.id, "revenue", "GBP")) as SeriesResult;
	assert.deepEqual(gbp.series[0].values, [2.55, 6.8, 3.4, 1.6]);
	assert.equal(gbp.total, 14.35);
	// The ratios use the converted revenue: one active and one paying install a day.
	assert.equal(((await inCurrency(g.id, "arpdau", "EUR")) as SeriesResult).total, 4.25);
	assert.equal(((await inCurrency(g.id, "arppu", "EUR")) as SeriesResult).total, 4.25);
	// By the hour too: a Saturday hour at Friday's rate.
	const hourly = (await inCurrency(g.id, "revenue", "EUR", {
		f: { from: "2026-11-28", to: "2026-11-28", grain: "hour" },
	})) as SeriesResult;
	assert.equal(hourly.series[0].values[12], 8);
});

test("a currency with no rate is excluded and named in the note", async (t) => {
	await withRates(t);
	const g = await bought("No rate", [
		["fx-n1", "2026-11-27", "ARS", 1000],
		["fx-n2", "2026-11-27", "USD", 10],
		["fx-n3", "2026-11-28", "KZT", 50],
	]);
	const r = (await inCurrency(g.id, "revenue", "EUR")) as SeriesResult;
	assert.equal(r.total, 8);
	assert.match(r.note ?? "", /ARS, KZT/);
	assert.match(r.note ?? "", /no ECB exchange rate/);
	const items = (await inCurrency(g.id, "top_items", "EUR")) as TableResult;
	assert.deepEqual(
		items.rows.map((x) => [x.item, x.revenue, x.purchases]),
		[["pack", 8, 1]],
	);
	assert.match(items.note ?? "", /ARS, KZT/);
	const spend = (await inCurrency(g.id, "spend_per_payer_dist", "EUR")) as HistogramResult;
	assert.equal(spend.n, 1);
	assert.match(spend.note ?? "", /ARS, KZT/);
	assert.match(((await inCurrency(g.id, "platforms", "EUR")) as TableResult).note ?? "", /ARS, KZT/);
});

test("the summary's period before the first stored rate converts at the earliest one, and says what it left out", async (t) => {
	await withRates(t);
	await putSetting(env.DB, CURRENCY_SETTING, "EUR");
	// The period before (2026-11-21 to 2026-11-25) is wholly before the fixture's first rate (2026-11-26).
	const g = await bought("Before the rates", [
		["fx-b1", "2026-11-24", "USD", 10.4],
		["fx-b2", "2026-11-24", "EUR", 1],
		["fx-b3", "2026-11-24", "ARS", 500],
		["fx-b4", "2026-11-27", "USD", 12.5],
	]);
	const s = await api<Summary>(`/games/${g.id}/summary?from=2026-11-26&to=2026-11-30`);
	assert.equal(s.body.previous_range.from, "2026-11-21");
	// 10.4 USD at the earliest rate (1.04 on 2026-11-26) and 1 EUR; the ARS has no rate at all.
	assert.deepEqual([s.body.current.revenue, s.body.previous.revenue], [10, 11]);
	assert.equal(s.body.note, undefined);
	assert.match(s.body.previous_note ?? "", /period before .*ARS/);
});

test("an experiment's revenue converts with a reporting currency, and without one counts only the main currency", async (t) => {
	await withRates(t);
	const g = await bought("Experiment money", [
		// control: 1700 JPY and 12.5 USD on Friday (170 and 1.25 a euro): 10 EUR each. b: 12.5 USD.
		["xm-c1", "2026-11-27", "JPY", 1700],
		["xm-c1", "2026-11-27", "USD", 12.5],
		["xm-b1", "2026-11-27", "USD", 12.5],
	]);
	await append(
		env.DB,
		g.id,
		[],
		[
			{ experiment: "money", install_id: "xm-c1", variant: "control", day: "2026-11-27" },
			{ experiment: "money", install_id: "xm-b1", variant: "b", day: "2026-11-27" },
		],
	);
	const experiment = {
		id: "money",
		goal: null,
		variants: [
			{ name: "control", weight: 1 },
			{ name: "b", weight: 1 },
		],
		started_at: Date.parse("2026-11-27T00:00Z"),
		stopped_at: Date.parse("2026-11-30T12:00Z"),
	};
	const at = Date.parse("2026-12-01T12:00Z");
	const money = (rows: ExperimentResults) => rows.map((r) => [r.variant, r.revenue, r.revenue_sq, r.payers.n]);
	// No reporting currency: the game's main currency (USD, its most frequent purchase), never yen added to dollars.
	assert.deepEqual(money(await experimentResults(env.DB, g.id, experiment, at)), [
		["control", 12.5, 156.25, 1],
		["b", 12.5, 156.25, 1],
	]);
	await putSetting(env.DB, CURRENCY_SETTING, "EUR");
	assert.deepEqual(money(await experimentResults(env.DB, g.id, experiment, at)), [
		["control", 20, 400, 1],
		["b", 10, 100, 1],
	]);
});

test("no reporting currency keeps per-currency revenue as before", async (t) => {
	await withRates(t);
	const g = await bought("Each currency apart", [
		["fx-k1", "2026-11-27", "USD", 10],
		["fx-k2", "2026-11-27", "EUR", 3],
	]);
	// The setting unset (read by the runner, or said by the caller): the main currency's amounts, never added to another's.
	for (const c of [
		{ db: env.DB, id: g.id, f: FX_DAYS },
		{ db: env.DB, id: g.id, f: FX_DAYS, reporting: null },
	]) {
		const r = (await runMetric(c, "revenue")) as SeriesResult;
		assert.equal(r.total, 10);
		assert.equal(r.note, undefined);
	}
	assert.equal(((await inCurrency(g.id, "revenue", null, { event: "EUR" })) as SeriesResult).total, 3);
	const items = (await inCurrency(g.id, "top_items", null)) as TableResult;
	assert.equal(items.columns[1].title, "Revenue (USD)");
	const s = await api<Summary>(`/games/${g.id}/summary?from=${FX_DAYS.from}&to=${FX_DAYS.to}`);
	assert.deepEqual(
		[s.body.currency, s.body.converted, s.body.current.revenue, s.body.note],
		["USD", false, 10, undefined],
	);
	assert.equal((await api<Game>(`/games/${g.id}`)).body.meta.reporting, null);
});

test("with a reporting currency every revenue figure converts: best sellers, spend, the platform table, LTV, the summary", async (t) => {
	await withRates(t);
	const payers = Array.from({ length: 15 }, (_, i): [string, string, string, number, string] => [
		`fx-l${i}`,
		"2026-11-27",
		"USD",
		12.5,
		"pack",
	]);
	const g = await bought("Every figure", [...payers, ["fx-s1", "2026-11-28", "SEK", 100, "gems"]]);
	// 12.5 USD at Friday's 1.25 and 100 SEK at Friday's 10 (Saturday has no rate of its own): 10 EUR each.
	const items = (await inCurrency(g.id, "top_items", "EUR")) as TableResult;
	assert.equal(items.columns[1].title, "Revenue (EUR)");
	assert.deepEqual(
		items.rows.map((x) => [x.item, x.revenue, x.purchases, x.installs, x.avg_price]),
		[
			["pack", 150, 15, 15, 10],
			["gems", 10, 1, 1, 10],
		],
	);
	const spend = (await inCurrency(g.id, "spend_per_payer_dist", "EUR")) as HistogramResult;
	assert.deepEqual([spend.n, spend.median], [16, 10]);
	const platforms = (await inCurrency(g.id, "platforms", "EUR")) as TableResult;
	assert.equal(platforms.columns.find((x) => x.key === "revenue")?.title, "Revenue (EUR)");
	assert.equal(platforms.rows[0].revenue, 160);
	const ltv = (await inCurrency(g.id, "ltv_curve", "EUR")) as CurveResult;
	assert.equal(ltv.series[0].values[0], 10, "160 EUR over 16 new installs on their first day");

	await putSetting(env.DB, CURRENCY_SETTING, "EUR");
	const s = await api<Summary>(`/games/${g.id}/summary?from=${FX_DAYS.from}&to=${FX_DAYS.to}`);
	assert.deepEqual([s.body.currency, s.body.converted, s.body.current.revenue], ["EUR", true, 160]);
	const chart = await api<SeriesResult>(`/games/${g.id}/metrics/revenue?from=${FX_DAYS.from}&to=${FX_DAYS.to}`);
	assert.equal(chart.body.total, 160, "a chart reads the setting itself");
	assert.equal((await api<Game>(`/games/${g.id}`)).body.meta.reporting, "EUR", "the admin shows money in it");
});

test("what people read calls an install a player; the ids scripts use keep install", () => {
	const words = METRICS.flatMap((m) => [m.title, m.about]);
	assert.deepEqual(
		words.filter((w) => /\binstalls?\b/i.test(w)),
		[],
	);
	const title = (id: string) => METRICS.find((m) => m.id === id)?.title;
	assert.deepEqual(["dau", "new_installs", "returning_installs", "paying_installs"].map(title), [
		"Daily players",
		"New players",
		"Returning players",
		"Paying players",
	]);
});

// One event of an install's only session of a day, as stored.
const stored = (install: string, day: string, type: string, name: string, status: string | null = null): EventRow => ({
	install_id: install,
	session_id: `s-${install}-${day}`,
	platform: "windows",
	runtime: "browser",
	version: "1.0.0",
	type,
	name,
	status,
	value: null,
	item: null,
	currency: null,
	fields: null,
	detail: null,
	fp: null,
	country: null,
	ts: Date.parse(`${day}T00:00:00Z`),
	day,
});
const findingsOf = async (id: string, from: string, to: string) =>
	(await api<{ insights: Insight[] }>(`/games/${id}/summary?from=${from}&to=${to}`)).body.insights;

test("the error finding counts the sessions that hit an error, not the errors", async () => {
	const { id } = await newGame("Error sessions");
	const day = "2026-11-10";
	const rows = Array.from({ length: 25 }, (_, i) => stored(`es-${i}`, day, "session_start", "start"));
	// Two sessions with an error, one of them with three.
	for (const install of ["es-0", "es-1", "es-1", "es-1"]) rows.push(stored(install, day, "error", "boom", "error"));
	await append(env.DB, id, rows);
	const found = (await findingsOf(id, day, day)).find((f) => f.dashboard === "quality");
	assert.equal(found?.title, "8% of sessions hit an error");
	assert.match(found?.detail ?? "", /^2 of 25 sessions this period\./);
});

test("the drop-off finding allows for players still on their way, and leaves the win rate out", async () => {
	const { id } = await newGame("Drop-off");
	const day = "2026-11-10";
	const rows = Array.from({ length: 12 }, (_, i) => stored(`dr-${i}`, day, "progress", "level-1", "complete"));
	for (const i of [0, 1, 2]) {
		const next = stored(`dr-${i}`, day, "progress", "level-2", "start");
		rows.push({ ...next, ts: next.ts + 1000 });
	}
	await append(env.DB, id, rows);
	const found = (await findingsOf(id, day, day)).find((f) => f.dashboard === "progression");
	assert.deepEqual(
		[found?.title, found?.detail],
		[
			"Players drop off most at level-1",
			"75% of the 12 players who reached it haven't got to the next stage yet. Some may still be playing.",
		],
	);
});

test("today alone, not over yet, is not called a fall against the whole day before", async () => {
	const { id } = await newGame("Only today");
	const day = new Date().toISOString().slice(0, 10);
	const before = addDays(day, -1);
	const rows = Array.from({ length: 10 }, (_, i) => stored(`ot-${i}`, before, "session_start", "start"));
	rows.push(stored("ot-0", day, "session_start", "start"));
	await append(env.DB, id, rows);
	assert.deepEqual(
		(await findingsOf(id, day, day)).map((f) => f.title),
		["Nothing stands out yet today"],
	);
});

test("the stage funnel lists stages by how many players reached them, whoever got to the last one first", async () => {
	const { id } = await newGame("Funnel order");
	const day = "2026-11-10";
	const reach = (install: string, stage: string, minute: number): EventRow => {
		const row = stored(install, day, "progress", stage, "start");
		return { ...row, ts: row.ts + minute * 60_000 };
	};
	// One tester opens an old save at the boss before anyone else has played; the rest go through in order.
	const rows = [reach("fo-tester", "3-boss", 0), reach("fo-tester", "1-intro", 1)];
	for (let i = 0; i < 39; i++) {
		rows.push(reach(`fo-${i}`, "1-intro", 10));
		if (i < 16) rows.push(reach(`fo-${i}`, "2-cave", 20));
		if (i < 8) rows.push(reach(`fo-${i}`, "3-boss", 30));
	}
	await append(env.DB, id, rows);
	const { body } = await api<TableResult>(`/games/${id}/metrics/funnel?from=${day}&to=${day}`);
	assert.deepEqual(
		body.rows.map((r) => [r.stage, r.reached, r.drop]),
		[
			["1-intro", 40, 60],
			["2-cave", 16, 43.75],
			["3-boss", 9, null],
		],
	);
	const found = (await findingsOf(id, day, day)).find((f) => f.dashboard === "progression");
	assert.match(found?.detail ?? "", /^60% of the 40 players/);
});

test("stages the same players reached are listed in the order they reached them", async () => {
	const { id } = await newGame("Funnel ties");
	const day = "2026-11-10";
	const rows = ["b-first", "a-second"].flatMap((stage, s) =>
		Array.from({ length: 3 }, (_, i) => {
			const row = stored(`ft-${i}`, day, "progress", stage, "start");
			return { ...row, ts: row.ts + s * 60_000 };
		}),
	);
	await append(env.DB, id, rows);
	const { body } = await api<TableResult>(`/games/${id}/metrics/funnel?from=${day}&to=${day}`);
	assert.deepEqual(
		body.rows.map((r) => r.stage),
		["b-first", "a-second"],
	);
});

test("a game's first players are the news, not a steady period", async () => {
	const { id } = await newGame("Launch");
	const day = "2026-11-10";
	await append(
		env.DB,
		id,
		Array.from({ length: 47 }, (_, i) => stored(`la-${i}`, day, "session_start", "start")),
	);
	const [first] = await findingsOf(id, day, day);
	assert.deepEqual(
		[first.tone, first.title, first.detail],
		["good", "47 players, up from none", "Nobody played in the period before."],
	);
});

// `players` new installs on a day, the first `back` of which play again the day after.
const cohort = (prefix: string, day: string, players: number, back: number) =>
	Array.from({ length: players }, (_, i) => `${prefix}-${i}`).flatMap((install, i) => [
		stored(install, day, "session_start", "start"),
		...(i < back ? [stored(install, addDays(day, 1), "session_start", "start")] : []),
	]);

test("a retention change is a finding only when it is more than chance", async () => {
	const titles = async (name: string, before: [number, number], after: [number, number]) => {
		const { id } = await newGame(name);
		// Two periods of two days each, with every new player on the first day.
		await append(env.DB, id, [...cohort("rb", "2026-11-08", ...before), ...cohort("ra", "2026-11-10", ...after)]);
		return (await findingsOf(id, "2026-11-10", "2026-11-11"))
			.filter((f) => f.dashboard === "retention")
			.map((f) => f.title);
	};
	assert.deepEqual(await titles("Few players", [32, 3], [97, 2]), [], "3 of 32, then 2 of 97: too few to call");
	assert.deepEqual(await titles("Many players", [320, 30], [970, 20]), ["Day 1 retention fell to 2.1%"]);
});
