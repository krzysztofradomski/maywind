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
	dayLabel,
	fmt,
	hourlyGrain,
	quadrant,
	query,
	range,
	type Scatter,
	scatterMiddle,
	scatterTable,
} from "../../admin/src/lib.ts";
import { OVERVIEW, PRESETS } from "../../admin/src/presets.ts";
import { METRIC } from "../../src/catalogue.ts";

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
		{ from: r.from, to: r.to, platform: "ios", runtime: "app", country: "DE", dim: "version" },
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
	for (const [id, layout] of layouts) {
		assert.ok(layout.length > 0, id);
		for (const w of layout) {
			const def = METRIC[w.metric];
			assert.ok(def, `${id}: unknown metric ${w.metric}`);
			if (w.dim) assert.ok(def.dims?.includes(w.dim), `${id}: ${w.metric} cannot be broken down by ${w.dim}`);
			if (def.event === "custom" && def.kind === "series")
				assert.ok(w.event || w.dim === "name", `${id}: ${w.metric} needs an event, or a split by name`);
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
	assert.deepEqual(t.csv.columns, ["Event", "Reach (%)", "Frequency (per active day)", "Installs", "Reading"]);
	assert.deepEqual(t.csv.rows[0], ["shop:open", 80, 3, 8, "core"]);
	assert.deepEqual(scatterMiddle([]), { x: 0, y: 0 });
	const one = [{ key: "only", x: 5, y: 1, n: 1 }];
	assert.equal(quadrant(one[0], scatterMiddle(one)), "core", "a point on the middle counts as high");
});
