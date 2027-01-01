// The KPI catalogue: every metric Maywind can chart, with its plain-language definition.
// Pure data, imported by both the Worker (to run metrics) and the admin app (to describe and pick them).

export type Unit = "count" | "percent" | "seconds" | "ms" | "mb" | "money" | "number";
export type Dim = "platform" | "runtime" | "version" | "country" | "source" | "name" | "status" | "item" | "field";
type Kind = "series" | "table" | "cohort" | "curve" | "funnel" | "histogram" | "scatter";
type Group =
	| "Engagement"
	| "Retention"
	| "Progression"
	| "Monetization"
	| "Economy"
	| "Custom events"
	| "Quality"
	| "Performance"
	| "Audience";

export type MetricDef = {
	id: string;
	title: string;
	group: Group;
	unit: Unit;
	kind: Kind;
	about: string; // what it is and how it is calculated, for people who don't know the jargon
	dims?: Dim[]; // breakdowns it supports
	event?: "custom" | "currency" | "text"; // needs (custom) or accepts (currency) a name to narrow it; "text" searches messages
	good?: "up" | "down"; // which direction is good news
	additive?: boolean; // daily values can be summed across days and across breakdown groups
	// runs only with a saved funnel (funnel=<id>), with a start and a return event (start=<matcher>&back=<matcher>), or
	// with the name of a numeric event field (field=<name>): it has no meaning without them
	needs?: "funnel" | "retention" | "field";
	// can be charted by the hour (UTC) for ranges of up to 14 days: grain=hour
	hourly?: true;
};

/** The dimensions every event and install has, which every metric can be split and filtered by. */
export const SEGMENTS = ["platform", "runtime", "version", "country", "source"] as const;
const SEG: Dim[] = [...SEGMENTS];

/** The longest range an hourly chart covers: 14 days is 336 buckets. */
export const MAX_HOURLY_DAYS = 14;

export const METRICS: MetricDef[] = [
	// --- Engagement
	{
		id: "dau",
		hourly: true,
		title: "Daily players",
		group: "Engagement",
		unit: "count",
		kind: "series",
		dims: SEG,
		good: "up",
		about:
			"People who played that day: everyone whose game sent at least one event (UTC), new or returning. Maywind knows a player only as one copy of the game on one device, so one person on two devices counts as two. By the hour (UTC) it is the different players who sent an event in each hour, so the hours don't add up to the day.",
	},
	{
		id: "new_installs",
		hourly: true,
		title: "New players",
		group: "Engagement",
		unit: "count",
		kind: "series",
		dims: SEG,
		good: "up",
		additive: true,
		about:
			"Players seen for the first time that day. In a browser a player is one browser at one web address, so a returning player whose browser storage was cleared counts as new. By the hour (UTC) it is the hour of the player's first event.",
	},
	{
		id: "returning_installs",
		title: "Returning players",
		group: "Engagement",
		unit: "count",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Daily players minus the ones who are new that day.",
	},
	{
		id: "wau",
		title: "Weekly players",
		group: "Engagement",
		unit: "count",
		kind: "series",
		good: "up",
		about: "Players active on that day or the 6 days before it (rolling 7 days).",
	},
	{
		id: "mau",
		title: "Monthly players",
		group: "Engagement",
		unit: "count",
		kind: "series",
		good: "up",
		about: "Players active on that day or the 29 days before it (rolling 30 days).",
	},
	{
		id: "stickiness",
		title: "Stickiness",
		group: "Engagement",
		unit: "percent",
		kind: "series",
		good: "up",
		about: "Daily players divided by monthly players. 20% means a typical player shows up 6 days a month.",
	},
	{
		id: "sessions",
		hourly: true,
		title: "Sessions",
		group: "Engagement",
		unit: "count",
		kind: "series",
		dims: SEG,
		good: "up",
		additive: true,
		about: "Play sessions started that day. A new session starts on launch and after 5 minutes in the background.",
	},
	{
		id: "sessions_per_install",
		title: "Sessions per player",
		group: "Engagement",
		unit: "number",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Sessions divided by daily players: how often players come back within a day.",
	},
	{
		id: "session_length",
		title: "Average session length",
		group: "Engagement",
		unit: "seconds",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Time between the first and last event of a session, averaged over that day's sessions.",
	},
	{
		id: "playtime_per_install",
		title: "Playtime per player",
		group: "Engagement",
		unit: "seconds",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Total session time that day divided by daily players.",
	},
	{
		id: "session_length_dist",
		title: "Session length spread",
		group: "Engagement",
		unit: "seconds",
		kind: "histogram",
		about:
			"How long sessions last, as bars: each bar counts the sessions in a range of lengths. The middle line is the median (half the sessions are shorter) and the tooltip gives the 90th percentile (nine in ten are shorter). An average hides a few very long sessions; this shows them. Time between a session's first and last event.",
	},
	{
		id: "sessions_per_install_dist",
		title: "Sessions per player spread",
		group: "Engagement",
		unit: "count",
		kind: "histogram",
		about:
			"How many sessions each player played in the period, as bars: each bar counts the players with that many. The median is the typical player; the 90th percentile is the keen one.",
	},
	{
		id: "playtime_per_install_dist",
		title: "Playtime per player spread",
		group: "Engagement",
		unit: "seconds",
		kind: "histogram",
		about:
			"How much time each player spent playing in the period (the length of its sessions added up), as bars of players.",
	},
	{
		id: "events_total",
		title: "Events received",
		group: "Engagement",
		unit: "count",
		kind: "series",
		dims: SEG,
		additive: true,
		about:
			"Every event stored that day, of any type. Useful for checking the SDK is wired up and for estimating volume.",
	},

	// --- Retention
	{
		id: "retention_cohorts",
		title: "Retention by first day",
		group: "Retention",
		unit: "percent",
		kind: "cohort",
		good: "up",
		about:
			"Each row is the players first seen on one day. Each cell is the share of them that played again exactly N days later.",
	},
	{
		id: "retention_curve",
		title: "Retention curve",
		group: "Retention",
		unit: "percent",
		kind: "curve",
		dims: SEG,
		good: "up",
		about: "Share of new players who play again N days after their first day, over all cohorts old enough to measure.",
	},
	{
		id: "event_retention",
		title: "Retention from an event",
		group: "Retention",
		unit: "percent",
		kind: "curve",
		dims: SEG,
		needs: "retention",
		good: "up",
		about:
			"Of the players who did a start event in this period (counted from each player's first time doing it in the period), the share that did a return event exactly N days later. Day N means the Nth day after that first start event, not any time up to it: a player who returns on day 3 only counts on day 3. A day with fewer than 15 eligible players is left empty.",
	},
	{
		id: "d1",
		title: "Day 1 retention",
		group: "Retention",
		unit: "percent",
		kind: "series",
		dims: SEG,
		good: "up",
		about:
			"Of the players first seen on a day, the share that played again the next day. Plotted on the first-seen day.",
	},
	{
		id: "d3",
		title: "Day 3 retention",
		group: "Retention",
		unit: "percent",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Of the players first seen on a day, the share that played again exactly 3 days later.",
	},
	{
		id: "d7",
		title: "Day 7 retention",
		group: "Retention",
		unit: "percent",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Of the players first seen on a day, the share that played again exactly 7 days later.",
	},
	{
		id: "d30",
		title: "Day 30 retention",
		group: "Retention",
		unit: "percent",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Of the players first seen on a day, the share that played again exactly 30 days later.",
	},

	// --- Progression
	{
		id: "funnel",
		title: "Progression funnel",
		group: "Progression",
		unit: "count",
		kind: "funnel",
		good: "up",
		about:
			"Of the players who started in this period: how many reached each stage, how many completed it, and how often they failed. The drop between stages is where players stop.",
	},
	{
		id: "custom_funnel",
		title: "Custom funnel",
		group: "Progression",
		unit: "count",
		kind: "funnel",
		dims: SEG,
		needs: "funnel",
		good: "up",
		about:
			"Of the players who did a funnel's first step in this period, how many went on to do each next step, in order and within the funnel's time window from the first step. The window starts at each player's first time doing step 1 in the period; doing step 1 again later doesn't restart it. Shows the share converted from the first step and from the step before, and the median time between steps.",
	},
	{
		id: "stage_starts",
		title: "Stage attempts",
		group: "Progression",
		unit: "count",
		kind: "series",
		dims: ["name", "field", ...SEG],
		additive: true,
		about: "Times a stage was started that day (progress events with status start).",
	},
	{
		id: "stage_completes",
		title: "Stages completed",
		group: "Progression",
		unit: "count",
		kind: "series",
		dims: ["name", "field", ...SEG],
		good: "up",
		additive: true,
		about: "Times a stage was completed that day.",
	},
	{
		id: "stage_fails",
		title: "Stage fails",
		group: "Progression",
		unit: "count",
		kind: "series",
		dims: ["name", "field", ...SEG],
		good: "down",
		additive: true,
		about: "Times a stage was failed that day.",
	},
	{
		id: "win_rate",
		title: "Win rate",
		group: "Progression",
		unit: "percent",
		kind: "series",
		dims: ["name", "field", ...SEG],
		about:
			"Completions divided by completions plus fails. A stage far below the others is too hard; far above, perhaps too easy.",
	},
	{
		id: "attempts_per_stage_dist",
		title: "Attempts per stage spread",
		group: "Progression",
		unit: "count",
		kind: "histogram",
		event: "custom",
		about:
			"How many times a player started a stage, as bars of players. Pick one stage or a prefix like level-*; with none, each player and stage counts once. A long tail means some players are stuck.",
	},

	// --- Monetization
	{
		id: "revenue",
		hourly: true,
		title: "Revenue",
		group: "Monetization",
		unit: "money",
		kind: "series",
		dims: ["name", "item", "field", ...SEG],
		good: "up",
		additive: true,
		event: "currency",
		about:
			"Sum of purchase amounts (business events) in your main currency, before store fees. With a reporting currency set in Settings, every currency converted into it at the ECB's rate of each purchase's day.",
	},
	{
		id: "transactions",
		hourly: true,
		title: "Purchases",
		group: "Monetization",
		unit: "count",
		kind: "series",
		dims: ["name", "item", "field", ...SEG],
		good: "up",
		additive: true,
		about: "Number of purchases that day.",
	},
	{
		id: "paying_installs",
		title: "Paying players",
		group: "Monetization",
		unit: "count",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Players who made at least one purchase that day.",
	},
	{
		id: "conversion",
		title: "Daily conversion",
		group: "Monetization",
		unit: "percent",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Share of daily players who made a purchase that day.",
	},
	{
		id: "arpdau",
		title: "Revenue per daily player (ARPDAU)",
		group: "Monetization",
		unit: "money",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Revenue divided by daily players.",
	},
	{
		id: "arppu",
		title: "Revenue per paying player (ARPPU)",
		group: "Monetization",
		unit: "money",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Revenue divided by the players who paid that day.",
	},
	{
		id: "spend_per_payer_dist",
		title: "Spend per paying player spread",
		group: "Monetization",
		unit: "money",
		kind: "histogram",
		event: "currency",
		about:
			"How much each paying player spent in the period, as bars of players, in the game's main currency (or the one you pick, or the reporting currency set in Settings). Wide bars on the right are the few big spenders; a typical payer is the median.",
	},
	{
		id: "ltv_curve",
		title: "Revenue per player by day (LTV)",
		group: "Monetization",
		unit: "money",
		kind: "curve",
		dims: SEG,
		good: "up",
		about:
			"Cumulative revenue per new player, N days after their first day. Where the curve flattens is roughly what one player is worth.",
	},
	{
		id: "top_items",
		title: "Best sellers",
		group: "Monetization",
		unit: "money",
		kind: "table",
		about: "Purchased items ranked by revenue.",
	},
	{
		id: "ad_impressions",
		hourly: true,
		title: "Ads shown",
		group: "Monetization",
		unit: "count",
		kind: "series",
		dims: ["name", "item", "status", "field", ...SEG],
		additive: true,
		about: "Ad events with action show. Break down by name for placement or item for network.",
	},
	{
		id: "ad_revenue",
		title: "Ad revenue",
		group: "Monetization",
		unit: "money",
		kind: "series",
		dims: ["name", "item", "field", ...SEG],
		good: "up",
		additive: true,
		about: "Sum of the value sent with ad events, if your ad network reports revenue per impression.",
	},

	// --- Economy
	{
		id: "resource_earned",
		hourly: true,
		title: "Currency earned",
		group: "Economy",
		unit: "number",
		kind: "series",
		dims: ["name", "item", "field", ...SEG],
		additive: true,
		event: "currency",
		about:
			"In-game currency given to players (resource events with flow source). Break down by name for each currency.",
	},
	{
		id: "resource_spent",
		hourly: true,
		title: "Currency spent",
		group: "Economy",
		unit: "number",
		kind: "series",
		dims: ["name", "item", "field", ...SEG],
		additive: true,
		event: "currency",
		about: "In-game currency players spent (resource events with flow sink).",
	},
	{
		id: "economy",
		title: "Sources and sinks",
		group: "Economy",
		unit: "number",
		kind: "table",
		about:
			"Where each in-game currency comes from and where it goes. Earned far above spent means the currency is piling up and losing value.",
	},

	// --- Custom events
	{
		id: "event_count",
		hourly: true,
		title: "Event count",
		group: "Custom events",
		unit: "count",
		kind: "series",
		dims: ["name", "field", ...SEG],
		additive: true,
		event: "custom",
		about: "Times a custom event happened. Pick one event, or a prefix ending in * such as shop:*.",
	},
	{
		id: "event_installs",
		title: "Players doing the event",
		group: "Custom events",
		unit: "count",
		kind: "series",
		dims: ["name", "field", ...SEG],
		event: "custom",
		about: "Players who sent the custom event at least once that day.",
	},
	{
		id: "event_value",
		title: "Event value (sum)",
		group: "Custom events",
		unit: "number",
		kind: "series",
		dims: ["name", "field", ...SEG],
		additive: true,
		event: "custom",
		about: "Sum of the number sent with the custom event.",
	},
	{
		id: "event_average",
		title: "Event value (average)",
		group: "Custom events",
		unit: "number",
		kind: "series",
		dims: ["name", "field", ...SEG],
		event: "custom",
		about: "Average of the number sent with the custom event.",
	},
	{
		id: "event_value_dist",
		title: "Event value spread",
		group: "Custom events",
		unit: "number",
		kind: "histogram",
		event: "custom",
		about:
			"The number sent with a custom event (pick one event, or a prefix ending in *), as bars of events: how the values spread, with the median and 90th percentile.",
	},
	{
		id: "field_value_dist",
		title: "Event field spread",
		group: "Custom events",
		unit: "number",
		kind: "histogram",
		event: "custom",
		needs: "field",
		about:
			"A numeric field sent with events (for example score), as bars of events. Needs the field's name; events where the field is text or missing are left out. Pick one event or a prefix ending in * to narrow it.",
	},
	{
		id: "feature_matrix",
		title: "Feature matrix",
		group: "Custom events",
		unit: "percent",
		kind: "scatter",
		event: "custom",
		about:
			"Each custom event as a point. Across: reach, the share of the period's active players who did it. Up: frequency, how many times it happened per active day of the players who did it (all of their active days, so a feature used in one burst reads lower than one used every day). Top right is core; top left is niche power use; bottom right is tried once; bottom left is rare. The 50 most reached events are shown; pick a prefix ending in * to look at a family.",
	},
	{
		id: "top_events",
		title: "Top custom events",
		group: "Custom events",
		unit: "count",
		kind: "table",
		about: "Custom events ranked by how often they happen.",
	},

	// --- Quality
	{
		id: "error_free_sessions",
		title: "Error-free sessions",
		group: "Quality",
		unit: "percent",
		kind: "series",
		dims: SEG,
		good: "up",
		about: "Share of sessions with no error of severity error or critical.",
	},
	{
		id: "errors",
		hourly: true,
		title: "Errors",
		group: "Quality",
		unit: "count",
		kind: "series",
		dims: ["status", ...SEG],
		good: "down",
		additive: true,
		about: "Errors reported by the game that day. Break down by status for severity.",
	},
	{
		id: "error_installs",
		title: "Players hitting errors",
		group: "Quality",
		unit: "count",
		kind: "series",
		dims: SEG,
		good: "down",
		about: "Players who reported at least one error that day.",
	},
	{
		id: "top_errors",
		title: "Top errors",
		group: "Quality",
		unit: "count",
		kind: "table",
		event: "text",
		about: "Error messages ranked by how often they happen, with the versions and platforms they appear on.",
	},

	// --- Performance: measured in players' browsers by the SDK. Timings show the 75th percentile: three in four sessions were at least this fast.
	{
		id: "lcp",
		title: "Largest contentful paint",
		group: "Performance",
		unit: "ms",
		kind: "series",
		dims: SEG,
		good: "down",
		about:
			"How long until the biggest thing on screen had appeared: when the game looked loaded. The 75th percentile: three in four sessions were at least this fast. Under 2.5 seconds is good, over 4 is poor.",
	},
	{
		id: "inp",
		title: "Interaction delay",
		group: "Performance",
		unit: "ms",
		kind: "series",
		dims: SEG,
		good: "down",
		about:
			"The slowest response to a tap, click or key press in a session (Interaction to Next Paint), 75th percentile. Under 200 ms feels instant, over 500 ms feels broken.",
	},
	{
		id: "cls",
		title: "Layout shift",
		group: "Performance",
		unit: "number",
		kind: "series",
		dims: SEG,
		good: "down",
		about:
			"How much the page jumped around without the player causing it (Cumulative Layout Shift), 75th percentile. Under 0.1 is good, over 0.25 is poor.",
	},
	{
		id: "fcp",
		title: "First contentful paint",
		group: "Performance",
		unit: "ms",
		kind: "series",
		dims: SEG,
		good: "down",
		about: "How long until anything at all appeared on screen, 75th percentile. Under 1.8 seconds is good.",
	},
	{
		id: "ttfb",
		title: "Time to first byte",
		group: "Performance",
		unit: "ms",
		kind: "series",
		dims: SEG,
		good: "down",
		about:
			"How long the server took to start answering the page request, 75th percentile. Under 0.8 seconds is good. Slow here means hosting or network, not the game's code.",
	},
	{
		id: "load_time",
		title: "Page load time",
		group: "Performance",
		unit: "ms",
		kind: "series",
		dims: SEG,
		good: "down",
		about: "How long until the page and everything it loads at start had finished loading, 75th percentile.",
	},
	{
		id: "boot_time",
		title: "Boot time",
		group: "Performance",
		unit: "ms",
		kind: "series",
		dims: SEG,
		good: "down",
		about:
			"How long the game took from starting to ready to play, as it reports it, 75th percentile. Unlike page load time, this covers native and engine games too.",
	},
	{
		id: "memory",
		title: "Memory use",
		group: "Performance",
		unit: "mb",
		kind: "series",
		dims: SEG,
		good: "down",
		about:
			"Memory the game was using when it measured itself, in megabytes, 75th percentile. A climb from one version to the next usually means a leak or heavier assets.",
	},
	{
		id: "fps",
		title: "Frame rate",
		group: "Performance",
		unit: "number",
		kind: "series",
		dims: SEG,
		good: "up",
		about:
			"Average frames per second while the game was on screen. 60 is smooth on most displays; under 30 feels choppy.",
	},
	{
		id: "slow_frames",
		title: "Slow frames",
		group: "Performance",
		unit: "percent",
		kind: "series",
		dims: SEG,
		good: "down",
		about: "Share of frames that took longer than 50 ms: the stutters a player notices.",
	},

	// --- Audience
	{
		id: "platforms",
		title: "Platforms",
		group: "Audience",
		unit: "count",
		kind: "table",
		about: "Active players, new players, sessions, day 1 retention and revenue per platform.",
	},
	{
		id: "versions",
		title: "Game versions",
		group: "Audience",
		unit: "count",
		kind: "table",
		about: "The same numbers per game version. Retention is for players who started on that version.",
	},
	{
		id: "countries",
		title: "Countries",
		group: "Audience",
		unit: "count",
		kind: "table",
		about: "The same numbers per country. Country comes from Cloudflare's edge; the IP address is never stored.",
	},
	{
		id: "sources",
		title: "Where players come from",
		group: "Audience",
		unit: "count",
		kind: "table",
		about:
			"The same numbers per source: where a web player's first visit came from. It is the link's utm_source, else the site that linked to the game, else direct. Unknown is every installed app, and players from before the SDK measured it. Use it to see which sites bring players who stay and pay.",
	},
];

/** Each metric by id. Ids arrive from URLs, links and agents, so the lookup has no prototype: METRIC.constructor is
 *  undefined, like any other unknown id. */
export const METRIC: Record<string, MetricDef> = Object.assign(
	Object.create(null) as Record<string, MetricDef>,
	Object.fromEntries(METRICS.map((m) => [m.id, m])),
);
export const GROUPS = [...new Set(METRICS.map((m) => m.group))];
/** What an alert watches (src/alerts.ts checks and evaluates it). Here, so the admin shares the shape. */
export const ALERT_KINDS = [
	"threshold",
	"change",
	"anomaly",
	"quiet",
	"new_error",
	"regressed_error",
	"refusals",
	"experiment",
] as const;
export type AlertRule =
	| { kind: "threshold"; metric: string; segment?: string; window: "1h" | "24h" | "7d"; op: ">" | "<"; value: number }
	| { kind: "change"; metric: string; segment?: string; window: "24h" | "7d"; pct: number } // vs the previous window, in the metric's bad direction
	| { kind: "anomaly"; metric: string; segment?: string; sd: number } // yesterday vs mean ± sd of the 28 days before
	| { kind: "quiet"; hours: number } // no events for N hours
	| { kind: "new_error" }
	| { kind: "regressed_error" }
	| { kind: "refusals"; min: number } // refused batches in 1h
	| { kind: "experiment" }; // any running experiment reaches a verdict
/** The channels one alert sends to, so one alert's deliveries are bounded. */
export const MAX_ALERT_CHANNELS = 3;
/** Whether an alert can watch the metric: one number a period, needing nothing more than a game (no funnel, field or
 *  custom event name to choose). `hourly` asks whether it is also counted by the hour. */
export const alertable = (m: MetricDef, hourly = false) =>
	m.kind === "series" && !m.needs && m.event !== "custom" && (!hourly || !!m.hourly);
export const DIM_LABEL: Record<Dim, string> = {
	platform: "Platform",
	runtime: "Runtime",
	version: "Version",
	country: "Country",
	source: "Source",
	name: "Name",
	status: "Status",
	item: "Item",
	field: "Field",
};
