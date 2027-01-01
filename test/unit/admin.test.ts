// The admin app's pure helpers: number formatting, the query a filter turns into, and the built-in dashboards.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	addDays,
	along,
	type Bins,
	binTable,
	bucketLabel,
	bucketTitle,
	change,
	chartFlags,
	databaseFill,
	dayLabel,
	dimLabel,
	exploreQuery,
	exploreWidget,
	type Filters,
	fmt,
	type Game,
	hourlyGrain,
	nameChoices,
	type PortfolioRow,
	portfolioTotals,
	quadrant,
	query,
	range,
	readExplore,
	type Scatter,
	scatterMiddle,
	scatterTable,
	type WidgetSpec,
} from "../../admin/src/lib.ts";
import { type Inline, parseMarkdown } from "../../admin/src/markdown.ts";
import { arranged, demoCharts, OVERVIEW, PRESETS, RETENTION_DEFAULT } from "../../admin/src/presets.ts";
import { proposalDiff } from "../../admin/src/proposal.ts";
import { describeSchedule, EMPTY, reportBody } from "../../admin/src/report-draft.ts";
import { METRIC } from "../../src/catalogue.ts";

test("dashboards follow the game's arrangement, and what it doesn't name comes after in the usual order", () => {
	const own = [
		{ id: "mine", name: "Mine", layout: [] },
		{ id: "late", name: "Late", layout: [] },
	];
	const usual = [...PRESETS.map((p) => p.id), "mine", "late"];
	const ids = (order: string[], hidden: string[] = []) => arranged(own, { order, hidden }).map((d) => d.id);
	assert.deepEqual(ids([]), usual);
	assert.deepEqual(
		arranged(own, {}).map((d) => d.id),
		usual,
		"an answer without an arrangement",
	);
	// "gone" was deleted since: it is passed over.
	assert.deepEqual(ids(["mine", "gone", "quality"]), [
		"mine",
		"quality",
		...usual.filter((id) => id !== "mine" && id !== "quality"),
	]);
	const some = arranged(own, { order: ["mine"], hidden: ["mine", "economy"] });
	assert.deepEqual(
		some.filter((d) => d.hidden).map((d) => d.id),
		["mine", "economy"],
		"hidden ones stay in the list, marked",
	);
	assert.deepEqual(some[0], { id: "mine", name: "Mine", own: true, hidden: true });
});

test("the Performance dashboard shows boot time, memory and frame rate by platform", () => {
	const perf = PRESETS.find((p) => p.id === "performance");
	const has = (metric: string, dim?: string) => perf?.layout.some((w) => w.metric === metric && w.dim === dim);
	assert.ok(has("boot_time") && has("memory") && has("fps", "platform"));
});

test("numbers read the way a person would say them", () => {
	const cases = [
		[null, "count", "–"],
		[undefined, "count", "–"],
		[NaN, "count", "–"],
		[0, "count", "0"],
		[0.1, "count", "0.1"],
		[1854, "count", "1,854"],
		[12345, "count", "12.3K"],
		[46.94, "percent", "46.9%"],
		[100, "percent", "100%"],
		[42, "seconds", "42s"],
		[300, "seconds", "5m 00s"],
		[3725, "seconds", "1h 2m"],
		[0.025, "number", "0.025"],
		[0.1, "number", "0.1"],
		[49.688, "number", "49.69"],
		[850.4, "ms", "850 ms"],
		[1000, "ms", "1 s"],
		[2540, "ms", "2.5 s"],
		[0, "ms", "0 ms"],
		[412.4, "mb", "412 MB"],
		[1536, "mb", "1.5 GB"],
		[1.5, "money", "$1.50"],
		[654.44, "money", "$654"],
		[25000, "money", "$25K"],
	];
	for (const [v, unit, want] of cases as [number, Parameters<typeof fmt>[1], string][])
		assert.equal(fmt(v, unit), want, `${v} ${unit}`);
	assert.equal(fmt(1500, "count", "USD", true), "1.5K", "short form for tight spaces");
	assert.equal(fmt(3, "money", "EUR"), "€3.00");
	assert.equal(fmt(3, "money", "not a currency"), "3 not a currency", "an unknown currency code still prints");
	assert.equal(dayLabel("2026-12-03"), "Dec 3");
	assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("filters become the query the API expects", () => {
	const f = {
		days: 7,
		platform: "ios",
		runtime: "app",
		version: "",
		country: "DE",
		source: "itch.io",
		compare: false,
		segment: "",
		segments: null,
	};
	const r = range(f);
	assert.equal(r.to, new Date().toISOString().slice(0, 10));
	assert.equal(r.from, addDays(r.to, -6), "seven days includes today");
	const q = new URLSearchParams(query(f, { dim: "version", event: null }));
	assert.deepEqual(
		Object.fromEntries(q),
		{ from: r.from, to: r.to, platform: "ios", runtime: "app", country: "DE", source: "itch.io", dim: "version" },
		"empty filters are left out",
	);
	assert.deepEqual(
		range({ ...f, from: "2026-01-01", to: "2026-01-31" }),
		{ from: "2026-01-01", to: "2026-01-31" },
		"an explicit range wins",
	);
	// The filter bar's segment goes along; a widget's own segment replaces it, and "" asks for all installs.
	const payers = { ...f, segment: "payers" };
	assert.equal(new URLSearchParams(query(payers)).get("segment"), "payers");
	assert.equal(new URLSearchParams(query(payers, { segment: "whales" })).get("segment"), "whales");
	assert.equal(new URLSearchParams(query(payers, { segment: "" })).get("segment"), null);
});

test("every built-in dashboard widget names a real metric, a breakdown it supports and a width that fits", () => {
	const layouts: [string, typeof OVERVIEW][] = [
		["overview", OVERVIEW],
		...PRESETS.map((p): [string, typeof OVERVIEW] => [p.id, p.layout]),
	];
	assert.equal(new Set(PRESETS.map((p) => p.id)).size, PRESETS.length, "preset ids are unique");
	// A custom-event chart blends every event unless it names one: a series may split by name instead; a distribution
	// of events' values or fields must name one (C11). The stage distribution counts each stage once without one.
	const unnarrowed = (w: WidgetSpec) => {
		const def = METRIC[w.metric];
		if (def?.event !== "custom" || w.event) return false;
		if (def.kind === "series") return w.dim !== "name";
		return def.kind === "histogram" && def.group === "Custom events";
	};
	assert.ok(unnarrowed({ metric: "event_value_dist" }) && unnarrowed({ metric: "field_value_dist", field: "score" }));
	assert.ok(unnarrowed({ metric: "event_count" }) && !unnarrowed({ metric: "event_count", dim: "name" }));
	assert.ok(
		!unnarrowed({ metric: "event_value_dist", event: "shop:*" }) && !unnarrowed({ metric: "attempts_per_stage_dist" }),
	);
	for (const [id, layout] of layouts) {
		assert.ok(layout.length > 0, id);
		for (const w of layout) {
			const def = METRIC[w.metric];
			assert.ok(def, `${id}: unknown metric ${w.metric}`);
			if (w.dim) assert.ok(def.dims?.includes(w.dim), `${id}: ${w.metric} cannot be broken down by ${w.dim}`);
			assert.ok(
				!unnarrowed(w),
				`${id}: ${w.metric} needs an event${def.kind === "series" ? ", or a split by name" : ""}`,
			);
			if (w.w !== undefined) assert.ok(Number.isInteger(w.w) && w.w >= 3 && w.w <= 12, `${id}: width ${w.w}`);
		}
	}
});

test("hourly buckets are labelled in UTC, with the day at midnight", () => {
	assert.equal(bucketLabel("2026-12-03"), "Dec 3", "a day keeps its label");
	assert.equal(bucketLabel("2026-12-03T00"), "Dec 3", "midnight names the day");
	assert.equal(bucketLabel("2026-12-03T05"), "05:00");
	assert.equal(bucketLabel("2026-12-03T23"), "23:00");
	assert.equal(bucketTitle("2026-12-03T05"), "Dec 3, 05:00 UTC");
	assert.equal(bucketTitle("2026-12-03"), "Dec 3");
});

test("the hour switch applies only to ranges of 14 days or less and to metrics flagged hourly", () => {
	const f = {
		days: 7,
		grain: "hour" as const,
		platform: "",
		runtime: "",
		version: "",
		country: "",
		source: "",
		compare: false,
		segment: "",
		segments: null,
	};
	assert.equal(hourlyGrain(f, METRIC.dau), "hour");
	assert.equal(hourlyGrain({ ...f, days: 14 }, METRIC.sessions), "hour");
	assert.equal(hourlyGrain({ ...f, days: 30 }, METRIC.dau), undefined, "over 14 days");
	assert.equal(
		hourlyGrain({ ...f, from: "2026-01-01", to: "2026-01-15" }, METRIC.dau),
		undefined,
		"15 days picked by hand",
	);
	assert.equal(hourlyGrain({ ...f, from: "2026-01-01", to: "2026-01-14" }, METRIC.dau), "hour");
	assert.equal(hourlyGrain(f, METRIC.d1), undefined, "retention is per day");
	assert.equal(hourlyGrain({ ...f, grain: "day" }, METRIC.dau), undefined);
	assert.equal(hourlyGrain({ ...f, grain: undefined }, METRIC.dau), undefined);
});

test("a histogram's median line sits inside the bar that holds it, by the scale of the bars", () => {
	const bins = (scale: "linear" | "log", edges: number[]): Bins => ({
		unit: "number",
		scale,
		median: null,
		p90: null,
		n: 4,
		bins: edges.slice(1).map((to, i) => ({ from: edges[i], to, n: 1 })),
	});
	const linear = bins("linear", [0, 10, 20, 30, 40]);
	assert.equal(along(linear, 0), 0);
	assert.equal(along(linear, 15), 0.375, "half way through the second of four bars");
	assert.equal(along(linear, 40), 1, "the last edge closes the last bar");
	assert.equal(along(linear, 99), 1, "a value past the bars stays on the chart");
	assert.equal(along(linear, -5), 0, "and so does one before them");
	const log = bins("log", [1, 10, 100, 1000]);
	assert.ok(Math.abs(along(log, 31.6227766) - 0.5 / 3 - 1 / 3) < 1e-6, "the middle of the second bar, by ratio");
	assert.equal(along(bins("linear", [7, 7]), 7), 0.5, "one bar of one value");
});

test("a histogram metric has no breakdown, and the picker leaves out the one that needs a field's name", () => {
	const spread = Object.values(METRIC).filter((m) => m.kind === "histogram");
	assert.deepEqual(spread.map((m) => m.id).sort(), [
		"attempts_per_stage_dist",
		"event_value_dist",
		"field_value_dist",
		"playtime_per_install_dist",
		"session_length_dist",
		"sessions_per_install_dist",
		"spend_per_payer_dist",
	]);
	for (const m of spread) assert.equal(m.dims, undefined, m.id);
	assert.equal(METRIC.feature_matrix.dims, undefined);
	assert.deepEqual(
		spread.filter((m) => m.needs === "field").map((m) => m.id),
		["field_value_dist"],
	);
});

test("a histogram's table says the game's currency, shares add up to the bars shown, and the CSV keeps the numbers", () => {
	const h: Bins = {
		unit: "money",
		scale: "linear",
		median: 5,
		p90: 9,
		n: 100,
		bins: [
			{ from: 1, to: 5, n: 30 },
			{ from: 5, to: 9, n: 10 },
		],
	};
	const t = binTable(h, "EUR");
	assert.equal(t.rows[0].range, "under €5.00");
	assert.equal(t.rows[1].range, "€5.00 and over");
	assert.ok(!JSON.stringify(t.rows).includes("$"));
	assert.deepEqual(
		t.rows.map((r) => r.share),
		[75, 25],
		"of the 40 values the bars hold, not of all 100",
	);
	assert.deepEqual(t.csv.rows[0], [1, 5, 30, 75]);
	assert.deepEqual(t.csv.columns, ["From", "To", "Count", "Share (%)"]);
	const counts = binTable(
		{
			...h,
			unit: "count",
			bins: [
				{ from: 1, to: 2, n: 2 },
				{ from: 2, to: 3, n: 1 },
				{ from: 3, to: 4, n: 1 },
			],
		},
		"USD",
	);
	assert.deepEqual(
		counts.rows.map((r) => r.range),
		["1", "2", "3 and over"],
	);
});

test("the feature matrix names each point's quadrant by the middle of the points, and its table and CSV agree", () => {
	const m: Scatter = {
		x: { label: "Reach", unit: "percent" },
		y: { label: "Frequency", unit: "number" },
		points: [
			{ key: "shop:open", x: 80, y: 3, n: 8 },
			{ key: "boss:rematch", x: 10, y: 4, n: 1 },
			{ key: "tutorial:skip", x: 90, y: 0.2, n: 9 },
			{ key: "secret:door", x: 5, y: 0.1, n: 1 },
		],
	};
	const mid = scatterMiddle(m.points);
	assert.deepEqual(mid, { x: 45, y: 1.6 }, "the median of each axis");
	assert.deepEqual(
		m.points.map((p) => quadrant(p, mid)),
		["core", "niche power use", "tried once", "rare"],
	);
	const t = scatterTable(m);
	assert.deepEqual(
		t.rows.map((r) => [r.key, r.reach, r.frequency, r.installs, r.reading]),
		[
			["shop:open", 80, 3, 8, "core"],
			["boss:rematch", 10, 4, 1, "niche power use"],
			["tutorial:skip", 90, 0.2, 9, "tried once"],
			["secret:door", 5, 0.1, 1, "rare"],
		],
	);
	assert.deepEqual(t.csv.columns, ["Event", "Reach (%)", "Frequency (per active day)", "Players", "Reading"]);
	assert.deepEqual(t.csv.rows[0], ["shop:open", 80, 3, 8, "core"]);
	assert.deepEqual(scatterMiddle([]), { x: 0, y: 0 });
	const one = [{ key: "only", x: 5, y: 1, n: 1 }];
	assert.equal(quadrant(one[0], scatterMiddle(one)), "core", "a point on the middle counts as high");
});

// --- Explore's address

const EXPLORED: Filters = {
	days: 7,
	platform: "ios",
	runtime: "app",
	version: "1.1.0",
	country: "DE",
	source: "itch.io",
	compare: true,
	grain: "hour",
	segment: "whales",
	segments: ["payers", "beat_level_6"],
};

test("Explore's address holds the whole question, and reading it back gives the same chart", () => {
	const questions: WidgetSpec[] = [
		{ metric: "d1", viz: "line" },
		{ metric: "custom_funnel", funnel: "shop", dim: "platform" },
		{
			metric: "event_retention",
			start: { type: "design", name: "tutorial:complete" },
			back: { type: "session_start" },
		},
		{ metric: "event_count", dim: "field", field: "hero", event: "round:*" },
		{ metric: "field_value_dist", field: "score" },
	];
	for (const spec of questions) assert.deepEqual(readExplore(exploreQuery(spec, EXPLORED)).spec, spec);
	assert.deepEqual(readExplore(exploreQuery({ metric: "dau" }, EXPLORED)).filters, EXPLORED);
	const ranged = {
		...EXPLORED,
		from: "2026-01-01",
		to: "2026-01-31",
		segments: null,
		compare: false,
		grain: "day" as const,
	};
	assert.deepEqual(readExplore(exploreQuery({ metric: "dau" }, ranged)).filters, ranged);
	assert.equal(readExplore("m=sessions").filters, null, "an address without filters keeps the ones already chosen");
	assert.deepEqual(readExplore("m=dau&seg=").filters?.segments, [], "comparing, with none picked yet");
});

test("anything odd in Explore's address falls back to the default, and reading it never throws", () => {
	const spec = (q: string) => readExplore(q).spec;
	for (const m of ["nope", "", "constructor", "__proto__", "toString"]) assert.equal(spec(`m=${m}`).metric, "dau", m);
	assert.equal(spec("m=dau&dim=item").dim, undefined, "a breakdown the metric doesn't have");
	assert.equal(spec("m=event_count&dim=field").dim, undefined, "a field split without a field");
	assert.equal(spec("m=event_count&dim=field&field=a%22b").field, undefined);
	assert.equal(spec("m=dau&field=hero").field, undefined, "a field where it means nothing");
	assert.equal(spec("m=custom_funnel&funnel=no%20spaces").funnel, undefined);
	assert.equal(spec("m=dau&funnel=shop").funnel, undefined);
	assert.equal(spec(`m=revenue&event=${"x".repeat(201)}`).event, undefined);
	assert.equal(spec("m=dau&event=coins").event, undefined, "dau takes no event");
	assert.equal(spec("m=dau&viz=%3Cscript%3E").viz, undefined);
	for (const start of [
		"%7Bnope",
		encodeURIComponent('{"type":"click"}'),
		encodeURIComponent(`{"type":"design","name":"${"a".repeat(1100)}"}`),
	])
		assert.deepEqual(
			spec(`m=event_retention&start=${start}&back=${encodeURIComponent('{"type":"session_start"}')}`).start,
			RETENTION_DEFAULT.start,
			start.slice(0, 20),
		);
	const f = readExplore(
		"days=0&platform=switch&runtime=native&country=germany&source=two%20words&version=" +
			"v".repeat(40) +
			"&segment=a%20b&seg=a,a,b%20c,d,e,f,g&from=2026-02-01&to=2026-01-01&cmp=yes&grain=minute",
	).filters;
	assert.deepEqual(f, {
		days: 30,
		platform: "",
		runtime: "",
		version: "",
		country: "",
		source: "",
		compare: false,
		grain: "day",
		segment: "",
		segments: ["a", "d", "e", "f"],
	});
	assert.equal(readExplore("from=2020-01-01&to=2026-01-01").filters?.from, undefined, "more than a year");
	for (const junk of ["%%%", "m=%E0%A4%A", "&&&=", "m=dau&m=wau", "start=%7B%7D&m=event_retention"])
		assert.ok(METRIC[readExplore(junk).spec.metric], junk);
	assert.equal(readExplore("m=wau", (m) => m.id !== "wau").spec.metric, "dau", "a metric the demo can't answer");
});

test("Add to dashboard keeps what Explore shows: the comparison, the segment and the hour", () => {
	const f: Filters = { ...EXPLORED, platform: "", grain: "day", segments: null };
	assert.deepEqual(exploreWidget({ metric: "d1" }, { ...f, segments: ["a", "b"] }), {
		metric: "d1",
		w: 6,
		segments: ["a", "b"],
	});
	assert.deepEqual(
		exploreWidget({ metric: "d1", dim: "platform" }, { ...f, segments: ["a", "b"] }),
		{ metric: "d1", dim: "platform", w: 6, segment: "whales" },
		"a chart with a breakdown isn't compared, so it keeps the one segment",
	);
	assert.deepEqual(exploreWidget({ metric: "d1" }, { ...f, segments: [] }).segment, "whales");
	assert.equal(exploreWidget({ metric: "sessions" }, { ...f, grain: "hour" }).grain, "hour");
	assert.equal(exploreWidget({ metric: "d1" }, { ...f, grain: "hour" }).grain, undefined, "d1 isn't hourly");
	assert.equal(exploreWidget({ metric: "sessions" }, { ...f, days: 30, grain: "hour" }).grain, undefined);
	assert.equal(exploreWidget({ metric: "top_events" }, f).w, 12);
});

test("the public demo's Explore offers only charts it has answers for", () => {
	const charts = demoCharts();
	for (const w of [...OVERVIEW, ...PRESETS.flatMap((p) => p.layout)])
		assert.ok(charts.get(w.metric)?.includes(w.dim ?? null), `${w.metric} by ${w.dim}`);
	assert.deepEqual(charts.get("custom_funnel"), [null, "platform", "runtime", "version", "country", "source"]);
	assert.deepEqual(charts.get("event_count"), ["name"], "split by name: its chart always is");
	assert.equal(charts.has("field_value_dist"), false, "the demo game sends no fields");
});

test("the name a chart asks for is suggested from what it reads: stages, events, money or currencies", () => {
	const meta = {
		events: ["shop:open"],
		stages: ["level-1", "level-2"],
		money: ["USD"],
		currencies: ["gold"],
	} satisfies Partial<Game["meta"]>;
	assert.deepEqual(nameChoices(METRIC.attempts_per_stage_dist, meta), ["level-1", "level-2"], "C7: stages");
	assert.deepEqual(nameChoices(METRIC.event_count, meta), ["shop:open"]);
	assert.deepEqual(nameChoices(METRIC.revenue, meta), ["USD"]);
	assert.deepEqual(nameChoices(METRIC.resource_earned, meta), ["gold"]);
	assert.deepEqual(nameChoices(METRIC.top_errors, meta), [], "error text is searched, never suggested");
});

test("a breakdown's label is read safely: a stored dim nobody knows shows as it is, never a prototype's", () => {
	assert.equal(dimLabel("platform"), "Platform");
	for (const odd of ["constructor", "__proto__", "toString", "hourly"]) assert.equal(dimLabel(odd), odd);
});

test("the portfolio's Total adds counts across games and revenue within each currency only", () => {
	const row = (
		id: string,
		currency: string,
		now: Record<string, number | null>,
		before: Record<string, number | null>,
	) => ({ id, name: id, days: 7, from: "", to: "", currency, current: now, previous: before }) satisfies PortfolioRow;
	const totals = portfolioTotals([
		row(
			"a",
			"USD",
			{ dau: 10, new_installs: 2, sessions: 30, revenue: 2.5 },
			{ dau: 8, new_installs: 1, sessions: 20, revenue: 0 },
		),
		row(
			"b",
			"EUR",
			{ dau: 5, new_installs: null, sessions: 7, revenue: 4 },
			{ dau: 1, new_installs: 3, sessions: 2, revenue: 1 },
		),
		row(
			"c",
			"USD",
			{ dau: 1, new_installs: 1, sessions: 1, revenue: 1 },
			{ dau: 0, new_installs: 0, sessions: 0, revenue: 2 },
		),
		// Nobody paid in this one in either period: its currency is left out.
		row(
			"d",
			"JPY",
			{ dau: 1, new_installs: 0, sessions: 1, revenue: 0 },
			{ dau: 0, new_installs: 0, sessions: 0, revenue: null },
		),
	]);
	assert.deepEqual(totals.dau, { current: 17, previous: 9 });
	assert.deepEqual(totals.new_installs, { current: 3, previous: 4 }, "a missing figure counts as none");
	assert.deepEqual(totals.sessions, { current: 39, previous: 22 });
	assert.deepEqual(totals.revenue, [
		{ currency: "USD", current: 3.5, previous: 2 },
		{ currency: "EUR", current: 4, previous: 1 },
	]);
	assert.deepEqual(portfolioTotals([]).revenue, []);
});

test("with a reporting currency every portfolio row is in it, so the Total's revenue is one sum", () => {
	const row = (id: string, now: number, before: number): PortfolioRow => ({
		id,
		name: id,
		days: 7,
		from: "",
		to: "",
		currency: "EUR",
		converted: true,
		current: { dau: 1, new_installs: 1, sessions: 1, revenue: now },
		previous: { dau: 1, new_installs: 1, sessions: 1, revenue: before },
	});
	assert.deepEqual(portfolioTotals([row("a", 2, 1), row("b", 4, 0.5)]).revenue, [
		{ currency: "EUR", current: 6, previous: 1.5 },
	]);
});

test("a portfolio change is coloured by which way is good, and a missing earlier value shows as a dash", () => {
	assert.deepEqual(change(120, 100, "count", "up"), { text: "+20%", tone: "good" });
	assert.deepEqual(change(80, 100, "count", "up"), { text: "-20%", tone: "bad" });
	// For a metric where down is good, a fall is good news.
	assert.deepEqual(change(80, 100, "count", "down"), { text: "-20%", tone: "good" });
	// Rates move in points.
	assert.deepEqual(change(42, 40, "percent", "up"), { text: "+2 pts", tone: "good" });
	assert.deepEqual(change(40, 40, "percent", "up"), { text: "no change", tone: "" });
	// Never an infinite or NaN change.
	for (const [now, before] of [
		[5, null],
		[null, 5],
		[null, null],
		[5, 0],
	] as const)
		assert.deepEqual(change(now, before, "count", "up"), { text: "–", tone: "" });
	assert.deepEqual(change(5, 0, "percent", "up"), { text: "+5 pts", tone: "good" });
});

test("a report's schedule reads as a sentence, and the form sends only what its schedule and scope use", () => {
	assert.equal(describeSchedule({ every: "day", hour: 6 }), "Every day at 06:00 UTC, covering yesterday");
	assert.equal(
		describeSchedule({ every: "week", hour: 8, weekday: 0 }),
		"Every Sunday at 08:00 UTC, covering the 7 days before",
	);
	assert.equal(
		describeSchedule({ every: "month", hour: 23, monthday: 28 }),
		"On day 28 of each month at 23:00 UTC, covering the 30 days before",
	);
	const draft = {
		...EMPTY,
		name: "R",
		every: "month" as const,
		monthday: 3,
		segment: "payers",
		dashboard: "retention",
	};
	assert.deepEqual(reportBody(draft, false), {
		name: "R",
		schedule: { every: "month", hour: 8, monthday: 3 },
		content: {
			summary: true,
			findings: true,
			experiments: false,
			errors: false,
			dashboard: "retention",
			segment: "payers",
		},
		channels: [],
	});
	// A portfolio report covers every game: no segment, dashboard, experiments or errors.
	assert.deepEqual(reportBody({ ...draft, every: "day", experiments: true }, true), {
		name: "R",
		schedule: { every: "day", hour: 8 },
		content: { summary: true, findings: true },
		channels: [],
	});
});

// --- the agent's answers: a safe Markdown subset, parsed into data and drawn as Preact nodes

const flat = (inline: Inline[]): string =>
	inline.map((n) => (n.t === "text" || n.t === "code" ? n.s : flat(n.c))).join("");

test("an answer links only to this game's pages; any other link renders as text", () => {
	const [p] = parseMarkdown(
		"See [the dashboard](#/g/demo/overview), [another game](#/g/other/overview), [a look-alike](#/g/demo-2/x), [team](#/team), [this page](/api/me), [the admin](http://admin.example/x), [elsewhere](https://evil.example/x), [script](javascript:alert(1)) and [data](data:text/html,x).",
		"demo",
	);
	assert.equal(p.t, "p");
	const inline = p.t === "p" ? p.c : [];
	const hrefs = inline.flatMap((n) => (n.t === "a" ? [n.href] : []));
	assert.deepEqual(hrefs, ["#/g/demo/overview"]);
	assert.equal(
		flat(inline),
		"See the dashboard, another game, a look-alike, team, this page, the admin, elsewhere, script and data.",
		"the label stays, the address is dropped",
	);
});

test("a bare address of this game's page becomes a link; another game's stays text", () => {
	const [p] = parseMarkdown("Details: #/g/demo/d/retention. Not #/g/other/overview or #/team.", "demo");
	const inline = p.t === "p" ? p.c : [];
	assert.deepEqual(
		inline.flatMap((n) => (n.t === "a" ? [[n.href, flat(n.c)]] : [])),
		[["#/g/demo/d/retention", "#/g/demo/d/retention"]],
	);
	assert.equal(flat(inline), "Details: #/g/demo/d/retention. Not #/g/other/overview or #/team.");
});

test("<img onerror> stays text", () => {
	const raw = '<img src=x onerror="alert(1)"> and <script>alert(2)</script>';
	const blocks = parseMarkdown(raw, "demo");
	assert.equal(blocks.length, 1);
	const [p] = blocks;
	const inline = p.t === "p" ? p.c : [];
	assert.ok(inline.length === 1 && inline[0].t === "text");
	assert.equal(flat(inline), raw);
	// Even inside bold and a link label, markup is only ever text.
	const [q] = parseMarkdown("**<b onclick=x>hi</b>** [<i>x</i>](#/a)", "demo");
	assert.equal(q.t === "p" ? flat(q.c) : "", "<b onclick=x>hi</b> <i>x</i>");
});

test("bold, lists and inline code are understood; nothing else is", () => {
	const blocks = parseMarkdown(
		"Day 1 retention is **31%**, down from `34%`.\n\nWatch:\n- level 3\n- level `5`\n\n1. first\n2. second\n\n*not italic*",
		"demo",
	);
	assert.deepEqual(
		blocks.map((b) => b.t),
		["p", "p", "ul", "ol", "p"],
	);
	const [first, , ul, ol, last] = blocks;
	assert.deepEqual(first.t === "p" ? first.c.map((n) => n.t) : [], ["text", "b", "text", "code", "text"]);
	assert.deepEqual(ul.t === "ul" ? ul.items.map(flat) : [], ["level 3", "level 5"]);
	assert.deepEqual(ol.t === "ol" ? ol.items.map(flat) : [], ["first", "second"]);
	assert.equal(last.t === "p" ? flat(last.c) : "", "*not italic*");
});

test("a proposal's diff treats every key as its own, and never shortens a value", () => {
	const long = "x".repeat(300);
	const live = { version: 3, values: { coins: 100, motd: "hi" }, rules: [] };
	const rows = proposalDiff(live, { values: { coins: 100, motd: long, constructor: 1, toString: "x" } });
	assert.deepEqual(
		rows.map((r) => [r.kind, r.name]),
		[
			["Changed", "motd"],
			["Added", "constructor"],
			["Added", "toString"],
		],
	);
	assert.ok(rows[0].detail.includes(long), "the whole new value is shown");
	// A key named __proto__ arrives as JSON: an own key, which is added like any other.
	const own: Record<string, unknown> = JSON.parse('{"__proto__": 2}');
	assert.deepEqual(
		proposalDiff({ version: 1, values: {}, rules: [] }, { values: own }).map((r) => [r.kind, r.name]),
		[["Added", "__proto__"]],
	);
	assert.deepEqual(
		proposalDiff({ version: 1, values: { constructor: 1 }, rules: [] }, { values: {} }).map((r) => [r.kind, r.name]),
		[["Removed", "constructor"]],
	);
});

test("a rule's row names it and its id: a name alone is the model's to choose", () => {
	const live = { version: 1, values: {}, rules: [{ id: "ios_boost", name: "iOS boost", rollout: 50 }] };
	const rows = proposalDiff(live, {
		values: {},
		rules: [
			{ id: "ios_boost", name: "iOS boost", rollout: 100 },
			{ id: "new_one", name: "iOS boost", rollout: 5 },
			{ id: "bare", rollout: 1 },
		],
	});
	assert.deepEqual(
		rows.map((r) => [r.kind, r.name]),
		[
			["Changed", "rule “iOS boost” (ios_boost)"],
			["Added", "rule “iOS boost” (new_one)"],
			["Added", "rule (bare)"],
		],
	);
});

test("a proposal that only reorders the rules shows the new order as its own row", () => {
	const a = { id: "a", name: "Alpha", rollout: 50 };
	const b = { id: "b", name: "Beta", rollout: 10 };
	const c = { id: "c", name: "Gamma", rollout: 5 };
	const live = { version: 2, values: {}, rules: [a, b] };
	assert.deepEqual(
		proposalDiff(live, { values: {}, rules: [b, a] }).map((r) => [r.kind, r.name, r.detail]),
		[["Reordered", "rules", "a, b → b, a"]],
	);
	assert.deepEqual(proposalDiff(live, { values: {}, rules: [a, b] }), [], "the same order is no change");
	// A rule added or removed isn't a reorder by itself: only the order of the rules on both sides counts.
	assert.deepEqual(
		proposalDiff(live, { values: {}, rules: [a, c, b] }).map((r) => r.kind),
		["Added"],
	);
	assert.deepEqual(
		proposalDiff({ ...live, rules: [a, b, c] }, { values: {}, rules: [c, a] }).map((r) => [r.kind, r.detail]),
		[
			["Removed", JSON.stringify(b)],
			["Reordered", "a, c → c, a"],
		],
	);
});

test("the database's size is judged against the limit it is heading for: Workers Free's, then Workers Paid's", () => {
	const at = (mb: number) => {
		const f = databaseFill(mb * 1e6);
		return [f.size, f.plan, f.limit, f.near];
	};
	assert.deepEqual(at(0.4), ["0.4 MB", "Workers Free", "500 MB", false]);
	assert.deepEqual(at(399), ["399 MB", "Workers Free", "500 MB", false]);
	assert.deepEqual(at(400), ["400 MB", "Workers Free", "500 MB", true]);
	assert.deepEqual(at(499.9), ["500 MB", "Workers Free", "500 MB", true]);
	// Past 500 MB it can only be on Workers Paid.
	assert.deepEqual(at(501), ["501 MB", "Workers Paid", "10 GB", false]);
	assert.deepEqual(at(7990), ["8 GB", "Workers Paid", "10 GB", false]);
	assert.deepEqual(at(8000), ["8 GB", "Workers Paid", "10 GB", true]);
	assert.deepEqual(at(10_200), ["10.2 GB", "Workers Paid", "10 GB", true]);
});

test("a chart marks the days of new versions, config changes and experiments, one mark a day", () => {
	const days = Array.from({ length: 30 }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`);
	const version = (v: string, day: string) => ({ version: v, first_day: day, installs: 1 });
	const change = (label: string, day: string) => ({ day, label, note: `${label} in words` });
	assert.deepEqual(
		chartFlags(
			days,
			[version("1.0", "2026-12-01"), version("1.1", "2026-12-10"), version("0.9", "2026-10-01")],
			[change("config 3", "2026-12-20"), change("config 2", "2026-12-10"), change("config 1", "2026-11-30")],
		),
		[
			{ i: 9, label: "1.1", notes: ["New version: 1.1", "config 2 in words"] },
			{ i: 19, label: "config 3", notes: ["config 3 in words"] },
		],
		"nothing from before the period, nor on its first day; a version names a day it shares",
	);
	// A game tuned every day keeps its newest marks, and versions don't compete with config changes for room.
	const many = chartFlags(
		days,
		days.map((d, i) => version(`1.${i}`, d)),
		[...days].reverse().map((d, i) => change(`config ${30 - i}`, d)),
	);
	assert.deepEqual(
		many.map((f) => f.i),
		[26, 27, 28, 29, 25, 24, 23, 22, 21, 20],
	);
	assert.deepEqual(chartFlags(["2026-12-01T00", "2026-12-01T01"], [version("1", "2026-12-01")], []), []);
	assert.deepEqual(chartFlags(days, [], undefined), [], "a share link's game lists no changes");
});
