// The public demo's canned data: the files the build makes (scripts/demo-data.ts) and the mock adapter that
// serves them in the app (admin/src/demo.ts).

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { afterEach, test } from "node:test";
import { DEMO_PERIODS, type DemoIndex, demoApi, demoKey, demoLive } from "../../admin/src/demo.ts";
import { addDays, type Filters, query } from "../../admin/src/lib.ts";
import { DEMO_RETENTION, demoCharts, OVERVIEW, PRESETS } from "../../admin/src/presets.ts";
import { SEGMENTS as BREAKDOWNS, METRIC } from "../../src/catalogue.ts";
import type { StatusGroup } from "../../src/error-types.ts";
import type { HealthReport, SeriesResult, Summary, TableResult } from "../../src/metrics.ts";
import type { OnePlayer, RecentPlayer } from "../../src/player-types.ts";

// `pnpm test` builds first; these are the build's files, as the Worker serves them.
const DIR = "public/demo-data";
const read = <T>(name: string) => JSON.parse(readFileSync(`${DIR}/${name}.json`, "utf8")) as T;
const index = read<DemoIndex>("index");
const today = () => new Date().toISOString().slice(0, 10);
// The platforms the demo game has players on, as GET /games/<id> lists them.
const PLATFORMS = (index.game as { id: string; meta: { platforms: string[] } }).meta.platforms;
// The demo game's saved segments, as GET /games/<id>/segments lists them.
const SEGMENTS = index.segments.segments.map((s) => s.id);
// The demo game's saved funnels, as GET /games/<id>/funnels lists them.
const FUNNELS = index.funnels.funnels.map((f) => f.id);

// The app's fetch, pointed at the files on disk; every address asked for is written down.
const asked: string[] = [];
const realFetch = globalThis.fetch;
function serveFiles() {
	asked.length = 0;
	Object.assign(globalThis, {
		fetch: async (url: string) => {
			asked.push(url);
			const path = `public${url}`;
			return existsSync(path) ? new Response(readFileSync(path)) : new Response("missing", { status: 404 });
		},
	});
}
afterEach(() => {
	Object.assign(globalThis, { fetch: realFetch });
});

test("the build makes an answer for every chart on every dashboard, for each period, platform and segment", () => {
	assert.deepEqual(SEGMENTS, ["beat_level_6", "payers"], "the segments the demo shows, by name");
	assert.deepEqual(
		readdirSync(DIR).sort(),
		[
			"index.json",
			"players.json",
			...DEMO_PERIODS.flatMap((d) => [
				...["all", ...PLATFORMS].map((p) => `${d}-${p}.json`),
				...SEGMENTS.map((s) => `${d}-segment-${s}.json`),
			]),
		].sort(),
	);
	// The files' own last day, not today: midnight may have passed since the build.
	const day = index.generated;
	let answers = 0;
	const views = [
		...["", ...PLATFORMS].map((platform) => ({ platform, segment: "" })),
		...SEGMENTS.map((segment) => ({ platform: "", segment })),
	];
	for (const days of DEMO_PERIODS) {
		for (const { platform, segment } of views) {
			const now: Filters = {
				days,
				from: addDays(day, -(days - 1)),
				to: day,
				platform,
				runtime: "",
				version: "",
				country: "",
				source: "",
				compare: false,
				segment,
				segments: null,
			};
			const before: Filters = { ...now, from: addDays(day, -(2 * days - 1)), to: addDays(day, -days) };
			const name = segment ? `${days}-segment-${segment}` : `${days}-${platform || "all"}`;
			const file = read<Record<string, unknown>>(name);
			const has = (path: string) => {
				const at = demoKey(path, day);
				assert.ok(at && at.file === name, path);
				assert.ok(at.key in file, `no answer for ${path}`);
				answers++;
				return file[at.key];
			};
			// Asked exactly as the screens ask: the Overview's headline numbers, then every widget.
			const summary = has(`/games/demo/summary?${query(now)}`) as Summary;
			assert.ok(summary.current.events > 0, `${days} days on ${segment || platform || "all platforms"} has players`);
			for (const w of [...OVERVIEW, ...PRESETS.flatMap((p) => p.layout)]) {
				const extra = { dim: w.dim ?? undefined, event: w.event ?? undefined };
				const data = has(`/games/demo/metrics/${w.metric}?${query(now, extra)}`) as { kind: string };
				assert.equal(data.kind, METRIC[w.metric].kind, w.metric);
				if (METRIC[w.metric].kind === "series" && !w.dim) {
					const compared = has(`/games/demo/metrics/${w.metric}?${query(before, extra)}`) as SeriesResult;
					assert.equal(compared.days.at(-1), before.to, "the period before ends where this one starts");
				}
			}
			// Explore: every metric and breakdown it offers a visitor (the funnel and retention are checked below).
			for (const [metric, dims] of demoCharts())
				for (const dim of dims)
					if (!METRIC[metric].needs) has(`/games/demo/metrics/${metric}?${query(now, { dim: dim ?? undefined })}`);
			// The Add a chart drawer's retention from an event, for the pairs the demo has answers for.
			for (const { start, back } of DEMO_RETENTION) {
				const extra = { start: JSON.stringify(start), back: JSON.stringify(back) };
				const data = has(`/games/demo/metrics/event_retention?${query(now, extra)}`) as { kind: string };
				assert.equal(data.kind, "curve", JSON.stringify(start));
			}
			// The Funnels page: each saved funnel, as a whole and by each breakdown it offers.
			for (const funnel of FUNNELS)
				for (const dim of [undefined, ...BREAKDOWNS]) {
					const data = has(`/games/demo/metrics/custom_funnel?${query(now, { funnel, dim })}`) as TableResult;
					assert.equal(data.kind, "funnel", `${funnel} by ${dim}`);
					assert.ok(data.rows.length >= 2, `${funnel} by ${dim} has steps`);
				}
		}
	}
	assert.ok(answers > 2000, `${answers} answers`);
	assert.deepEqual(FUNNELS, ["tutorial_to_purchase"], "the funnels the demo shows");
	for (const f of readdirSync(DIR))
		assert.ok(statSync(`${DIR}/${f}`).size < 300_000, `${f} stays small enough to load at once`);
	assert.equal(index.game.id, "demo");
	assert.ok(
		index.reel.length > 100 && index.reel.every((e) => e.dt > 0 && e.dt <= index.reelMs),
		"a recording of live players",
	);
});

test("a request the demo has no answer for is recognised as such", () => {
	const day = "2026-12-03";
	const at = (qs: string) => demoKey(`/games/demo/metrics/dau?${qs}`, day);
	assert.deepEqual(at("from=2026-11-04&to=2026-12-03"), { file: "30-all", key: "/games/demo/metrics/dau" });
	assert.deepEqual(at("from=2026-11-27&to=2026-12-03&platform=ios&dim=version"), {
		file: "7-ios",
		key: "/games/demo/metrics/dau?dim=version",
	});
	assert.deepEqual(at("from=2026-10-05&to=2026-11-03"), { file: "30-all", key: "/games/demo/metrics/dau~before" });
	for (const [qs, why] of [
		["from=2026-11-04&to=2026-12-03&country=PL", "a country"],
		["from=2026-11-04&to=2026-12-03&source=itch.io", "a source"],
		["from=2026-11-04&to=2026-12-03&version=1.1.0", "a version"],
		["from=2026-11-01&to=2026-11-20", "a hand-picked range"],
		["from=2026-11-03&to=2026-12-02", "a period that does not end today"],
		["", "no dates"],
		["from=2026-11-04&to=2026-12-03&segment=payers&platform=ios", "a segment with a platform"],
		["from=2026-11-04&to=2026-12-03&segment=../index", "a segment id that is not a plain file name"],
		["from=2026-11-04&to=2026-12-03&seg=%7B%7D", "a segment sent as rules"],
		["from=2026-11-27&to=2026-12-03&grain=hour", "an hourly chart"],
	])
		assert.equal(at(qs), null, why);
	assert.deepEqual(at("from=2026-11-04&to=2026-12-03&segment=payers&dim=version"), {
		file: "30-segment-payers",
		key: "/games/demo/metrics/dau?dim=version",
	});
});

test("the mock adapter answers like the API, from files only, and keeps the demo ending today", async (t) => {
	serveFiles();
	const games = await demoApi<{ games: { id: string; name: string }[] }>("/games");
	assert.deepEqual(
		games.games.map((g) => [g.id, g.name]),
		[["demo", "Paper Kites (demo)"]],
	);
	// The Portfolio asks each game's row for a week or a month, and the demo answers both for its one game.
	for (const days of [7, 30]) {
		const row = await demoApi<{ id: string; days: number; to: string }>(`/games/demo/portfolio?days=${days}`);
		assert.deepEqual([row.id, row.days, row.to], ["demo", days, today()]);
	}
	await assert.rejects(demoApi("/games/demo/portfolio?days=14"), /no data for this view/);
	await assert.rejects(demoApi("/portfolio?days=7"), /no data for this view/);
	assert.deepEqual(await demoApi("/games/demo/dashboards"), { dashboards: [] });
	const { segments } = await demoApi<DemoIndex["segments"]>("/games/demo/segments");
	assert.deepEqual(
		segments.map((s) => s.name),
		["Beat level 6", "Payers"],
	);
	const { funnels } = await demoApi<DemoIndex["funnels"]>("/games/demo/funnels");
	assert.deepEqual(
		funnels.map((f) => f.name),
		["Tutorial to first purchase"],
	);
	const counted = await demoApi<{ installs: number; to: string }>("/games/demo/segment-count?segment=payers");
	assert.ok(counted.installs > 0 && counted.to === today(), "the Segments page's count, ending today");
	await assert.rejects(demoApi("/games/demo/segment-count?segment=nobody"), /no data for this view/);
	for (const odd of ["constructor", "__proto__", "toString"])
		await assert.rejects(demoApi(`/games/demo/segment-count?segment=${odd}`), /no data for this view/, odd);
	const month = `from=${addDays(today(), -29)}&to=${today()}`;
	const dau = await demoApi<SeriesResult>(`/games/demo/metrics/dau?${month}`);
	assert.equal(dau.days.length, 30);
	assert.equal(dau.days.at(-1), today());
	assert.ok((dau.total ?? 0) > 20);
	assert.deepEqual(
		[...new Set(asked)],
		["/demo-data/index.json", "/demo-data/30-all.json"],
		"each file is fetched once",
	);

	// Ten days later, with the same files: the same numbers, on later days.
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 10 * 86400000 });
	const later = `from=${addDays(today(), -29)}&to=${today()}`;
	const moved = await demoApi<SeriesResult>(`/games/demo/metrics/dau?${later}`);
	assert.equal(moved.days.at(-1), today());
	assert.equal(moved.days.at(-1), addDays(dau.days.at(-1) ?? "", 10));
	assert.deepEqual(moved.series, dau.series);
	const game = await demoApi<{ meta: { first_day: string } }>("/games/demo");
	const sinceBuild = Math.round((Date.parse(today()) - Date.parse(index.generated)) / 86400000);
	assert.ok(sinceBuild >= 10);
	assert.equal(game.meta.first_day, addDays((index.game as unknown as typeof game).meta.first_day, sinceBuild));
	t.mock.timers.reset();

	// What it cannot answer, it says so; it never falls back to asking the Worker.
	await assert.rejects(demoApi(`/games/demo/metrics/dau?${month}&country=PL`), /no data for this view/);
	await assert.rejects(demoApi("/games/other/summary"), /no data for this view/);
	await assert.rejects(demoApi("/games/demo/dashboards/mine", "PUT"), /nothing here can be changed/);
	assert.ok(
		asked.every((url) => url.startsWith("/demo-data/")),
		asked.join(" "),
	);
});

test("the Live page's recording repeats, so players keep arriving whenever someone looks", () => {
	const start = Date.UTC(2026, 11, 3, 12, 0, 0);
	let since = start - 20000;
	const seen: { ts: number; session: string }[] = [];
	// Three minutes of polling every three seconds, as the page does: longer than the recording.
	for (let now = start; now <= start + 180000; now += 3000) {
		const d = demoLive(index, since, now);
		assert.equal(d.now, now);
		assert.ok(
			d.events.every((e) => e.ts > since && e.ts <= now),
			"only what happened since the last look",
		);
		assert.equal(d.per_minute.length, 30);
		assert.ok(d.active_installs > 0 && d.stages.length > 0);
		seen.push(...d.events);
		since = d.now;
	}
	assert.ok(seen.length > index.reel.length * 1.5, "the recording came round again");
	assert.deepEqual(
		seen.map((e) => e.ts),
		seen.map((e) => e.ts).sort((a, b) => a - b),
		"in the order it happened",
	);
	const first = seen.find((e) => e.ts < start + 60000);
	const again = seen.find((e) => first && e.ts === first.ts + index.reelMs);
	assert.ok(first && again && again.session !== first.session, "a repeat is a new session, not the old one back");
	// Two visitors looking at the same moment see the same players.
	assert.deepEqual(demoLive(index, start - 5000, start), demoLive(index, start - 5000, start));
});

test("the demo answers the Setup page's health request from its canned files, with dates moved to today", async () => {
	serveFiles();
	const h = await demoApi<HealthReport>("/games/demo/health");
	assert.equal(
		h.counts.some((c) => c.day === today() && c.reason === "ok"),
		true,
	);
	assert.ok(h.sdks.length > 0 && h.events.length > 0 && h.events.length <= 50);
	assert.ok(
		h.counts.some((c) => c.reason !== "ok" && c.sample),
		"a refusal with its sample, for the card to show",
	);
});

test("the demo's errors were last seen in the past at any hour, also earlier in the day than the files were made", async (t) => {
	serveFiles();
	t.mock.timers.enable({ apis: ["Date"], now: Date.parse(addDays(index.generated, 1)) + 60_000 }); // 00:01 the day after
	const { groups } = await demoApi<{ groups: StatusGroup[] }>("/games/demo/errors");
	assert.ok(groups.length > 0);
	for (const g of groups) assert.ok(g.last_ts <= Date.now(), `${g.message}: ${new Date(g.last_ts).toISOString()}`);
});

test("the demo answers the Errors page: groups with stacks, a regression first, and the page's filters", async () => {
	serveFiles();
	const list = (qs = "") => demoApi<{ groups: StatusGroup[] }>(`/games/demo/errors?${qs}`).then((r) => r.groups);
	const all = await list();
	assert.equal(all.length, 3);
	assert.equal(all[0].regressed, true, "the regressed group first");
	assert.match(all[0].message, /TypeError/);
	assert.deepEqual(all.map((g) => g.status).sort(), ["open", "resolved", "resolved"]);
	assert.ok(all.every((g) => g.spark.length === 14 && g.versions.length > 0 && g.last_ts <= Date.now()));
	assert.deepEqual(
		(await list("regressed=1")).map((g) => g.message),
		[all[0].message],
	);
	assert.equal((await list("status=open")).length, 1);
	assert.equal((await list("version=nope")).length, 0);
	for (const g of all) {
		const one = await demoApi<{ group: StatusGroup; stacks: { detail: string }[] }>(`/games/demo/errors/${g.id}`);
		assert.equal(one.group.id, g.id);
		assert.ok(one.stacks.length > 0 && one.stacks[0].detail.includes("\n    at "), "a stack");
	}
	for (const odd of ["constructor", "__proto__", "toString", "nope"])
		await assert.rejects(demoApi(`/games/demo/errors/${odd}`), /no data for this view/, odd);
	await assert.rejects(
		demoApi(`/games/demo/errors/${all[0].id}`, "PATCH"),
		/nothing here can be changed/,
		"a visitor changes nothing",
	);
	assert.ok(
		asked.every((url) => url.startsWith("/demo-data/")),
		asked.join(" "),
	);
	for (const f of readdirSync(DIR))
		assert.ok(statSync(`${DIR}/${f}`).size < 300_000, `${f} stays small enough to load at once`);
});

test("the demo answers the Config and A/B tests pages: its test shows a verdict, and nothing can be changed", async () => {
	serveFiles();
	const config = await demoApi<{ version: number; values: Record<string, unknown>; rules: unknown[] }>(
		"/games/demo/config",
	);
	assert.ok(config.version > 0 && Object.keys(config.values).length > 0 && Array.isArray(config.rules));
	const { experiments } = await demoApi<{
		experiments: { id: string; verdict: { sentence: string; state: string; rows: unknown[] }; results: unknown[] }[];
	}>("/games/demo/experiments");
	assert.equal(experiments.length, 1, "the demo's one test");
	assert.ok(experiments[0].verdict.sentence.length > 20, "it shows a verdict");
	assert.equal(experiments[0].verdict.rows.length, 2);
	await assert.rejects(
		demoApi("/games/demo/experiments/level6_difficulty/rollout", "POST"),
		/nothing here can be changed/,
		"a visitor rolls nothing out",
	);
});

test("the demo lists players and answers each one's page, and no error links to a player it doesn't hold", async () => {
	serveFiles();
	const { players } = await demoApi<{ players: RecentPlayer[] }>("/games/demo/recent-installs");
	assert.equal(players.length, 12);
	for (const p of players) {
		const one = await demoApi<OnePlayer>(`/games/demo/installs/${p.install}`);
		assert.equal(one.install.install, p.install);
		assert.ok(one.sessions.length > 0 && one.sessions[0].events.length > 0, p.install);
	}
	for (const nobody of ["install-nobody", "constructor", "__proto__"])
		await assert.rejects(demoApi(`/games/demo/installs/${nobody}`), /only the players it lists/);
	for (const { stacks } of Object.values(index.error_details))
		for (const s of stacks) assert.equal(s.install, undefined);
});
