// The dashboards every game starts with. They use the same widgets as custom dashboards,
// so any of them can be duplicated and changed.
import { type Dim, SEGMENTS } from "../../src/catalogue.ts";
import type { Matcher } from "../../src/segments.ts";
import type { Boards, Dashboard } from "./lib.ts";

// A new retention-from-an-event chart starts as ordinary retention: counted from the first launch, back on any launch.
export const RETENTION_DEFAULT: { start: Matcher; back: Matcher } = {
	start: { type: "session_start" },
	back: { type: "session_start" },
};
// The start and return events the public demo has canned answers for (scripts/demo-data.ts): the default above, and
// the demo game's tutorial. Any other pair a visitor picks has no answer there.
export const DEMO_RETENTION: { start: Matcher; back: Matcher }[] = [
	RETENTION_DEFAULT,
	{ start: { type: "design", name: "tutorial:complete" }, back: { type: "session_start" } },
];

export const OVERVIEW: Dashboard["layout"] = [
	{ metric: "dau", viz: "area", w: 8, title: "Daily players" },
	{ metric: "retention_curve", w: 4 },
	{ metric: "funnel", w: 12 },
	{ metric: "new_installs", dim: "platform", viz: "bar", w: 6, title: "New players by platform" },
	{ metric: "dau", dim: "version", viz: "line", w: 6, title: "Version adoption" },
	{ metric: "top_events", w: 6 },
	{ metric: "top_errors", w: 6 },
];

/** What the public demo can chart from its canned answers (scripts/demo-data.ts): each metric on the Overview and the
 *  built-in dashboards with the breakdowns they use (null: not split), the saved funnels whole and by each install
 *  breakdown, and retention from the events in DEMO_RETENTION. Explore offers a visitor only these. */
export function demoCharts(): Map<string, (Dim | null)[]> {
	const charts = new Map<string, (Dim | null)[]>([
		["custom_funnel", [null, ...SEGMENTS]],
		["event_retention", [null]],
	]);
	for (const w of [...OVERVIEW, ...PRESETS.flatMap((p) => p.layout)]) {
		const dims = charts.get(w.metric) ?? [];
		if (!w.event && !dims.includes(w.dim ?? null)) charts.set(w.metric, [...dims, w.dim ?? null]);
	}
	return charts;
}

export const PRESETS: (Dashboard & { about: string })[] = [
	{
		id: "engagement",
		name: "Engagement",
		about: "How many people play, how often and for how long.",
		layout: [
			{ metric: "dau", viz: "area", w: 6 },
			{ metric: "new_installs", viz: "bar", w: 6 },
			{ metric: "wau", w: 4 },
			{ metric: "mau", w: 4 },
			{ metric: "stickiness", w: 4 },
			{ metric: "sessions", dim: "platform", viz: "bar", w: 6, title: "Sessions by platform" },
			{ metric: "session_length", w: 6 },
			{ metric: "sessions_per_install", w: 6 },
			{ metric: "playtime_per_install", w: 6 },
			{ metric: "session_length_dist", w: 6 },
			{ metric: "returning_installs", w: 6 },
			{ metric: "events_total", viz: "bar", w: 6 },
		],
	},
	{
		id: "retention",
		name: "Retention",
		about: "Whether new players come back, and which ones do.",
		layout: [
			{ metric: "retention_cohorts", w: 12 },
			{ metric: "retention_curve", w: 6 },
			{ metric: "retention_curve", dim: "platform", w: 6, title: "Retention curve by platform" },
			{ metric: "d1", w: 4 },
			{ metric: "d7", w: 4 },
			{ metric: "d30", w: 4 },
			{ metric: "d1", dim: "version", w: 6, title: "Day 1 retention by starting version" },
			{ metric: "retention_curve", dim: "country", w: 6, title: "Retention curve by country" },
		],
	},
	{
		id: "progression",
		name: "Progression",
		about: "How far players get and where the game is too hard or too easy.",
		layout: [
			{ metric: "funnel", w: 12 },
			{ metric: "win_rate", w: 6, title: "Win rate, all stages" },
			{ metric: "stage_fails", dim: "name", viz: "bar", w: 6, title: "Fails by stage" },
			{ metric: "stage_starts", viz: "bar", w: 6 },
			{ metric: "stage_completes", viz: "bar", w: 6 },
			{ metric: "funnel", viz: "table", w: 12, title: "Stage by stage" },
		],
	},
	{
		id: "monetization",
		name: "Monetization",
		about: "What the game earns, from whom, and what one player is worth.",
		layout: [
			{ metric: "revenue", viz: "bar", w: 8 },
			{ metric: "conversion", w: 4 },
			{ metric: "arpdau", w: 4 },
			{ metric: "arppu", w: 4 },
			{ metric: "paying_installs", w: 4 },
			{ metric: "ltv_curve", w: 6 },
			{ metric: "spend_per_payer_dist", w: 6 },
			{ metric: "transactions", dim: "name", viz: "bar", w: 6, title: "Purchases by item" },
			{ metric: "top_items", w: 6 },
			{ metric: "revenue", dim: "item", viz: "bar", w: 6, title: "Revenue by where it was bought" },
			{ metric: "ad_impressions", dim: "name", viz: "bar", w: 6, title: "Ads shown by placement" },
			{ metric: "ad_revenue", viz: "bar", w: 6 },
		],
	},
	{
		id: "economy",
		name: "Economy",
		about: "Where in-game currency comes from and where it goes.",
		layout: [
			{ metric: "resource_earned", dim: "item", viz: "bar", w: 6, title: "Earned, by source" },
			{ metric: "resource_spent", dim: "item", viz: "bar", w: 6, title: "Spent, by sink" },
			{ metric: "resource_earned", dim: "name", w: 6, title: "Earned per currency" },
			{ metric: "resource_spent", dim: "name", w: 6, title: "Spent per currency" },
			{ metric: "economy", w: 12 },
		],
	},
	{
		id: "events",
		name: "Custom events",
		about: "The events you send with maywind.design().",
		layout: [
			{ metric: "event_count", dim: "name", viz: "bar", w: 12, title: "Custom events per day" },
			{ metric: "top_events", w: 12 },
			{ metric: "feature_matrix", w: 12 },
			{ metric: "event_installs", dim: "name", w: 6, title: "Players doing each event" },
			{ metric: "event_value", dim: "name", viz: "bar", w: 6, title: "Event value per day" },
		],
	},
	{
		id: "quality",
		name: "Quality",
		about: "Errors your players hit, by version and platform.",
		layout: [
			{ metric: "error_free_sessions", w: 6 },
			{ metric: "errors", dim: "status", viz: "bar", w: 6, title: "Errors by severity" },
			{ metric: "errors", dim: "version", viz: "bar", w: 6, title: "Errors by version" },
			{ metric: "errors", dim: "platform", viz: "bar", w: 6, title: "Errors by platform" },
			{ metric: "top_errors", w: 12 },
			{ metric: "error_installs", w: 12 },
		],
	},
	{
		id: "performance",
		name: "Performance",
		about: "How fast the game loads and how smoothly it runs, measured in players' browsers.",
		layout: [
			{ metric: "lcp", w: 4 },
			{ metric: "inp", w: 4 },
			{ metric: "cls", w: 4 },
			{ metric: "fps", w: 6 },
			{ metric: "slow_frames", w: 6 },
			{ metric: "lcp", dim: "platform", w: 6, title: "Largest contentful paint by platform" },
			{ metric: "fps", dim: "version", w: 6, title: "Frame rate by version" },
			{ metric: "fps", dim: "platform", w: 6, title: "Frame rate by platform" },
			{ metric: "boot_time", w: 6 },
			{ metric: "memory", w: 6 },
			{ metric: "load_time", w: 4 },
			{ metric: "fcp", w: 4 },
			{ metric: "ttfb", w: 4 },
		],
	},
	{
		id: "audience",
		name: "Audience",
		about: "Who plays: platforms, countries, where they come from and game versions.",
		layout: [
			{ metric: "dau", dim: "platform", w: 6, title: "Active players by platform" },
			{ metric: "new_installs", dim: "country", viz: "bar", w: 6, title: "New players by country" },
			{ metric: "sources", w: 12 },
			{ metric: "countries", w: 12 },
			{ metric: "platforms", w: 12 },
			{ metric: "versions", w: 12 },
		],
	},
];

/** One line of the sidebar's dashboards: a built-in one or the game's own. */
export type ArrangedDashboard = { id: string; name: string; own: boolean; hidden: boolean };
/** Every dashboard of a game in its arrangement's order, the hidden ones marked. What the arrangement doesn't name
 *  comes after, in the usual order: the built-in ones, then the game's own. */
export function arranged(
	own: Dashboard[],
	{ order = [], hidden = [] }: Omit<Boards, "dashboards">,
): ArrangedDashboard[] {
	const place = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
	return [...PRESETS.map((d) => ({ ...d, own: false })), ...own.map((d) => ({ ...d, own: true }))]
		.map((d) => ({ id: d.id, name: d.name, own: d.own, hidden: hidden.includes(d.id) }))
		.sort((a, b) => place(a.id) - place(b.id));
}
