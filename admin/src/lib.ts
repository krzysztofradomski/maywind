// API client, formatting and the small shared state of the admin app.
import { createContext } from "preact";
import { useContext, useEffect, useRef, useState } from "preact/hooks";
import { isPlatform, isRuntime, NAME } from "../../sdk/wire.ts";
import { DIM_LABEL, type Dim, MAX_HOURLY_DAYS, METRIC, type MetricDef, type Unit } from "../../src/catalogue.ts";
import { can, canAddGames, canEditTemplates, canManageDeployment, type Principal } from "../../src/roles.ts";
import {
	checkMatcher,
	type FunnelDef,
	MAX_COMPARED,
	MAX_MATCHER_BYTES,
	type Matcher,
	type SegmentDef,
} from "../../src/segments.ts";
import { RETENTION_DEFAULT } from "./presets.ts";

export { can, canAddGames, canEditTemplates, canManageDeployment };

import { demoApi } from "./demo.ts";

// On the public demo every request for data is answered from canned files (demo.ts), not by the Worker.
let demo = false;
export const showDemoData = () => {
	demo = true;
};

// A share link's view (#/s/<token>) asks with the link's token in a header, never in an address, and without the
// member's cookie: it reads only what the link shows, whoever opened it.
let shareToken: string | null = null;
export const readAsShareLink = (token: string) => {
	shareToken = token;
};

export async function api<T = unknown>(
	path: string,
	init?: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<T> {
	if (demo && path !== "/me") return demoApi<T>(path, init?.method);
	const res = await fetch(`/api${path}`, {
		method: init?.method ?? "GET",
		headers: {
			...(init?.body === undefined ? {} : { "content-type": "application/json" }),
			...(shareToken ? { "x-maywind-share": shareToken } : {}),
		},
		body: init?.body === undefined ? undefined : JSON.stringify(init.body),
		credentials: shareToken ? "omit" : "same-origin",
		signal: init?.signal,
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok) {
		if (res.status === 401 && path !== "/login") window.dispatchEvent(new Event("mw-signed-out"));
		throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
	}
	return data as T;
}

const scope = (p: string | null) => p?.split("?")[0];

// Fetches `path` and refetches when it changes. When only the query changes (the part after `?`), keeps showing the
// previous data, as stale, while the next loads; when the path itself changes (another game), shows none.
export function useApi<T>(path: string | null, refreshMs = 0) {
	const [state, set] = useState<{ data: T | null; error: string | null; loading: boolean; path: string | null }>({
		data: null,
		error: null,
		loading: !!path,
		path: null,
	});
	const [tick, setTick] = useState(0);
	useEffect(() => {
		if (!path) return;
		let alive = true;
		set((s) => ({ ...s, loading: true }));
		api<T>(path).then(
			(data) => alive && set({ data, error: null, loading: false, path }),
			(e: Error) =>
				alive &&
				set((s) => ({ data: scope(s.path) === scope(path) ? s.data : null, error: e.message, loading: false, path })),
		);
		const timer = refreshMs ? setInterval(() => setTick((t) => t + 1), refreshMs) : 0;
		return () => {
			alive = false;
			clearInterval(timer);
		};
	}, [path, tick]);
	// What the state holds belongs to the path it was fetched for: after the path (not just its query) changes, that is not this one, and
	// switching games must never show the old game's report while the new one loads.
	const mine = scope(state.path) === scope(path);
	const data = mine ? state.data : null;
	return {
		data,
		error: mine ? state.error : null,
		loading: mine ? state.loading : !!path,
		stale: state.loading && data !== null,
		reload: () => setTick((t) => t + 1),
	};
}

// Fetches every path in the list, together, and refetches when the list changes. For a chart that asks the same
// question several ways (one per compared segment); an empty list fetches nothing.
export function useApis<T>(paths: string[]) {
	const key = paths.join("\n");
	const [state, set] = useState<{ key: string; data: T[] | null; error: string | null }>({
		key: "",
		data: null,
		error: null,
	});
	useEffect(() => {
		if (!paths.length) return;
		let alive = true;
		Promise.all(paths.map((p) => api<T>(p))).then(
			(data) => alive && set({ key, data, error: null }),
			(e: Error) => alive && set({ key, data: null, error: e.message }),
		);
		return () => {
			alive = false;
		};
	}, [key]);
	const mine = state.key === key && paths.length > 0;
	return { data: mine ? state.data : null, error: mine ? state.error : null, loading: !mine && paths.length > 0 };
}

/** One request's outcome: its answer, or why it failed. */
export type Settled<T> = { data: T } | { error: string };

// Fetches one path per id, together, and keeps each one's own outcome: a request that fails fails only its id. When
// the paths change, the previous outcomes stay (stale) until the new ones arrive, so a table doesn't blink.
export function useEach<T>(entries: { id: string; path: string }[]) {
	const key = entries.map((e) => e.path).join("\n");
	const [state, set] = useState<{ key: string; byId: Map<string, Settled<T>> } | null>(null);
	useEffect(() => {
		if (!entries.length) return;
		let alive = true;
		void Promise.all(
			entries.map((e) =>
				api<T>(e.path).then(
					(data): Settled<T> => ({ data }),
					(err: Error): Settled<T> => ({ error: err.message }),
				),
			),
		).then((got) => alive && set({ key, byId: new Map(entries.map((e, i) => [e.id, got[i]])) }));
		return () => {
			alive = false;
		};
	}, [key]);
	return { byId: state?.byId ?? null, stale: state !== null && state.key !== key };
}

export function useSize<T extends HTMLElement>() {
	const ref = useRef<T>(null);
	const [width, setWidth] = useState(0);
	useEffect(() => {
		if (!ref.current) return;
		const ro = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
		ro.observe(ref.current);
		return () => ro.disconnect();
	}, []);
	return [ref, width] as const;
}

// --- formatting

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const plain = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const small = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 }); // scores under 1 (layout shift) need the third digit

export function fmt(
	v: number | null | undefined,
	unit: Unit | "text" | undefined,
	currency = "USD",
	short = false,
): string {
	if (v === null || v === undefined || Number.isNaN(v)) return "–";
	switch (unit) {
		case "percent":
			return `${plain.format(Math.round(v * 10) / 10)}%`;
		case "seconds": {
			const s = Math.round(v);
			return s >= 3600
				? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
				: s >= 60
					? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`
					: `${s}s`;
		}
		case "ms":
			return v >= 1000 ? `${plain.format(Math.round(v / 100) / 10)} s` : `${Math.round(v)} ms`;
		case "mb":
			return v >= 1024 ? `${plain.format(Math.round(v / 102.4) / 10)} GB` : `${Math.round(v)} MB`;
		case "money":
			try {
				return new Intl.NumberFormat("en-US", {
					style: "currency",
					currency,
					notation: Math.abs(v) >= 10000 ? "compact" : "standard",
					maximumFractionDigits: Math.abs(v) < 100 ? 2 : 0,
				}).format(v);
			} catch {
				return `${plain.format(v)} ${currency}`;
			}
		default:
			return Math.abs(v) >= 10000 || (short && Math.abs(v) >= 1000)
				? compact.format(v)
				: Math.abs(v) < 1
					? small.format(v)
					: plain.format(v);
	}
}

/** How a figure moved since the period before, for a table cell: what to write, and "good" or "bad" by which way the
 *  metric's news is good ("" when flat or unknown). Rates move in points, everything else in percent; with no earlier
 *  value (or none to divide by) it is a dash, never an infinite or NaN change. */
export function change(
	now: number | null,
	before: number | null,
	unit: Unit,
	good: "up" | "down",
): { text: string; tone: "good" | "bad" | "" } {
	if (now === null || before === null || (!before && unit !== "percent")) return { text: "–", tone: "" };
	const diff = unit === "percent" ? now - before : ((now - before) / before) * 100;
	if (Math.abs(diff) < 0.5) return { text: "no change", tone: "" };
	const shown = Math.round(Math.abs(diff) * 10) / 10;
	return {
		text: `${diff > 0 ? "+" : "-"}${shown}${unit === "percent" ? " pts" : "%"}`,
		tone: diff > 0 === (good === "up") ? "good" : "bad",
	};
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const dayLabel = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
/** A breakdown's label. A stored widget's dim is data: an own key only, so "constructor" is shown as it is. */
export const dimLabel = (d: string): string => (Object.hasOwn(DIM_LABEL, d) ? DIM_LABEL[d as Dim] : d);
/** A chart's bucket on its axis: a day ("Dec 3"), or a UTC hour ("05:00", with the day at midnight). */
export const bucketLabel = (b: string) => (b.length > 10 && b.slice(11) !== "00" ? `${b.slice(11)}:00` : dayLabel(b));
/** The same bucket in a tooltip or table, where the day must be named too. */
export const bucketTitle = (b: string) => (b.length > 10 ? `${dayLabel(b)}, ${b.slice(11)}:00 UTC` : dayLabel(b));
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => iso(Date.parse(day) + n * 86400000);
export const ago = (ms: number) => {
	const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
	return s < 60
		? `${s}s`
		: s < 3600
			? `${Math.floor(s / 60)}m`
			: s < 86400
				? `${Math.floor(s / 3600)}h`
				: `${Math.floor(s / 86400)}d`;
};

// Fixed colours for things that keep their identity across charts.
export const SERIES = [
	"var(--s1)",
	"var(--s2)",
	"var(--s3)",
	"var(--s4)",
	"var(--s5)",
	"var(--s6)",
	"var(--s7)",
	"var(--s8)",
];
// The OSes take seven of the eight colours; "other" is grey. A runtime is another kind of thing, never in the same
// chart as a platform, so it reuses the first two.
const PLATFORM_COLOR: Record<string, string> = {
	ios: SERIES[0],
	android: SERIES[1],
	windows: SERIES[2],
	macos: SERIES[3],
	linux: SERIES[4],
	tvos: SERIES[5],
	visionos: SERIES[6],
};
const RUNTIME_COLOR: Record<string, string> = { browser: SERIES[0], app: SERIES[1] };
export const platformColor = (p: string) => PLATFORM_COLOR[p] ?? "var(--ink-3)";
/** The colour a breakdown's group keeps everywhere, for the breakdowns whose groups have one. */
export const entityColor = (dim: string | null | undefined, key: string) =>
	dim === "platform" ? platformColor(key) : dim === "runtime" ? (RUNTIME_COLOR[key] ?? "var(--ink-3)") : undefined;
export const seriesName = (key: string, fallback: string) => (key === "all" ? fallback : key);

// --- app state

export type Game = {
	id: string;
	name: string;
	public_key: string | null;
	/** The key before this one, still working; null once it is turned off. */
	previous_key: string | null;
	ingest_url: string;
	/** Days of events the game keeps; null keeps them until the game is deleted. */
	retention_days: number | null;
	/** What the team changed in the live game, newest first; left out for a share link. */
	changes?: { day: string; label: string; note: string }[];
	meta: {
		platforms: string[];
		runtimes: string[];
		countries: string[];
		/** Where web players' first visits came from, the busiest first. */
		sources: string[];
		events: string[];
		stages: string[];
		currencies: string[];
		money: string[];
		/** The reporting currency money is shown in, every currency converted (Settings); null or left out: none. */
		reporting?: string | null;
		/** The field keys events of each name carried in the last 30 days. */
		fields: Record<string, string[]>;
		versions: { version: string; first_day: string; installs: number }[];
		first_day: string | null;
		installs: number;
	};
};
/** A day a chart marks: a short label above the plot, and what happened in words for the tooltip. */
export type Flag = { i: number; label: string; notes: string[] };
/** The days a daily chart marks: the newest 4 new versions, and the newest 6 other days with a config change or an
 *  experiment that started or stopped. A day is one mark. The period's first day has nothing before it to compare with,
 *  so it gets none. Versions come first: TimeChart gives an earlier mark's label the room. */
export function chartFlags(
	days: (string | number)[],
	versions: Game["meta"]["versions"],
	changes: Game["changes"] = [],
): Flag[] {
	const at = (day: string) => days.indexOf(day);
	const flags = versions
		.map((v) => ({ i: at(v.first_day), label: v.version, notes: [`New version: ${v.version}`] }))
		.filter((f) => f.i > 0)
		.slice(-4);
	let others = 0;
	for (const c of changes) {
		const i = at(c.day);
		if (i <= 0) continue;
		const same = flags.find((f) => f.i === i);
		if (same) same.notes.push(c.note);
		else if (others++ < 6) flags.push({ i, label: c.label, notes: [c.note] });
	}
	return flags;
}

/** The names to suggest for a chart's event= (the "Only this event" box): the stages for a progression chart (which
 *  reads progress events), the custom events, the currencies money is paid in, or the in-game currencies. Error text is
 *  searched, never suggested. */
export function nameChoices(
	def: MetricDef,
	meta: Pick<Game["meta"], "events" | "stages" | "money" | "currencies">,
): string[] {
	if (def.event === "custom") return def.group === "Progression" ? meta.stages : meta.events;
	if (def.event === "text") return [];
	return def.unit === "money" ? meta.money : meta.currencies;
}
/** GET /games/<id>/health (src/metrics.ts `health`; a test checks the two agree). */
export type HealthReport = {
	counts: { day: string; reason: string; n: number; sample: string | null }[];
	sdks: { sdk: string; n: number; last_day: string }[];
	sdks_more: number;
	last_event: Record<string, number>;
	/** The newest version of each SDK this deployment knows, by name: { ts: "1.0.0", ... }. */
	latest_sdks: Record<string, string>;
	events: {
		type: string;
		name: string | null;
		status: string | null;
		value: number | null;
		item: string | null;
		currency: string | null;
		fields: string | null;
		detail: string | null;
		platform: string;
		runtime: string;
		version: string;
		country: string | null;
		ts: number;
	}[];
};
export type GameListItem = { id: string; name: string; created_at: number; week: number[] };
/** GET /games/<id>/portfolio: one game's row, with the figures of the period and of the one before it. */
export type PortfolioRow = {
	id: string;
	name: string;
	days: number;
	from: string;
	to: string;
	/** The game's main currency, or with `converted` the reporting currency every row's revenue is in. */
	currency: string;
	converted?: boolean;
	current: Record<string, number | null>;
	previous: Record<string, number | null>;
};
type Sum = { current: number; previous: number };
export type PortfolioTotals = Record<"dau" | "new_installs" | "sessions", Sum> & {
	revenue: ({ currency: string } & Sum)[];
};

/** The Portfolio's Total row, from its game rows: counts add up across games; revenue adds up within one currency
 *  only, and a currency nobody earned in is left out. With a reporting currency every row is in it: one sum. */
export function portfolioTotals(rows: PortfolioRow[]): PortfolioTotals {
	const add = (key: "dau" | "new_installs" | "sessions") => ({
		current: rows.reduce((n, r) => n + (r.current[key] ?? 0), 0),
		previous: rows.reduce((n, r) => n + (r.previous[key] ?? 0), 0),
	});
	const money = new Map<string, Sum>();
	for (const r of rows) {
		const [now, before] = [r.current.revenue ?? 0, r.previous.revenue ?? 0];
		if (!now && !before) continue;
		const sum = money.get(r.currency) ?? { current: 0, previous: 0 };
		money.set(r.currency, { current: sum.current + now, previous: sum.previous + before });
	}
	return {
		dau: add("dau"),
		new_installs: add("new_installs"),
		sessions: add("sessions"),
		revenue: [...money].map(([currency, sum]) => ({ currency, ...sum })),
	};
}
export type Filters = {
	days: number;
	from?: string;
	to?: string;
	platform: string;
	runtime: string;
	version: string;
	country: string;
	source: string;
	compare: boolean;
	/** "hour" draws hourly charts where it can (see hourlyGrain); absent means by day. */
	grain?: "day" | "hour";
	/** A saved segment's id: every chart and headline shows only its installs. "" for all installs. */
	segment: string;
	/** The saved segments compared side by side, up to four; null when not comparing. */
	segments: string[] | null;
};

/** The last 30 days of every player. */
export const EVERYONE: Filters = {
	days: 30,
	platform: "",
	runtime: "",
	version: "",
	country: "",
	source: "",
	compare: false,
	segment: "",
	segments: null,
};
export { MAX_COMPARED };
export type SavedSegment = { id: string; name: string; def: SegmentDef; updated_at: number };
export type SavedFunnel = { id: string; name: string; def: FunnelDef; updated_at: number };
export type WidgetSpec = {
	metric: string;
	viz?: string;
	w?: number;
	dim?: Dim | null;
	event?: string | null;
	/** With dim "field": the event field the chart is split by. */
	field?: string | null;
	title?: string;
	/** For a retention-from-an-event chart: the event installs are counted from, and the one that counts as a return. */
	start?: Matcher;
	back?: Matcher;
	/** A saved segment's id: the widget always shows only those installs. */
	segment?: string;
	/** Set by the server when that segment no longer exists: the widget runs unsegmented and says "segment deleted". */
	segment_deleted?: boolean;
	/** Saved segments' ids, up to four: a one-line chart drawn once per segment, side by side (as "Compare segments"). */
	segments?: string[];
	/** Set by the server: the compared segments that no longer exist, which the widget leaves out and names. */
	segments_deleted?: string[];
	/** "hour" draws the chart by the UTC hour when the period is short enough and the metric allows it; "day" never does. */
	grain?: "day" | "hour";
	/** For the custom funnel: the saved funnel's id. */
	funnel?: string;
	/** Set by the server when that funnel no longer exists: the widget asks for nothing and says "funnel deleted". */
	funnel_deleted?: boolean;
};
export type Dashboard = { id: string; name: string; layout: WidgetSpec[]; position?: number };
/** GET /games/<id>/dashboards: the game's own dashboards, and how all of them are arranged (not told to a share link). */
export type Boards = { dashboards: Dashboard[]; order?: string[]; hidden?: string[] };
/** GET /templates: a layout every game can start a dashboard from. */
export type Template = { id: string; name: string; layout: WidgetSpec[]; updated_at: number };
/** GET /games/<id>/shares: a live share link, without the link itself (it is shown once). */
export type ShareLink = {
	id: string;
	dashboard: string;
	created_by: string;
	created_at: number;
	expires_at: number | null;
};

export type Me = Pick<Principal, "kind" | "name" | "role" | "games"> & {
	ok: boolean;
	// The member's id: how the Team page tells which row is yours. The admin token has none.
	id?: string | null;
	ingest_url: string;
	demo_id: string;
	// Signed in through Cloudflare Access: no passwords or invite links, and sign-out goes through Access.
	access?: boolean;
	features: Record<string, boolean>;
	/** The database's size, for who manages the deployment; null when the host doesn't say. */
	database_bytes?: number | null;
};

// What one D1 database may hold on each Cloudflare plan (content/pricing.md gives the source and the date).
const DATABASE_LIMITS = [
	{ plan: "Workers Free", bytes: 500e6, limit: "500 MB" },
	{ plan: "Workers Paid", bytes: 10e9, limit: "10 GB" },
] as const;
/** How full the database is. The Worker can't know its plan, so the size is judged against the smallest limit it hasn't
 *  passed: `near` from 80% of it. */
export function databaseFill(bytes: number) {
	const [free, paid] = DATABASE_LIMITS;
	const { plan, limit, bytes: max } = bytes <= free.bytes ? free : paid;
	const mb = bytes / 1e6;
	const size =
		mb >= 1000 ? `${+(mb / 1000).toFixed(1)} GB` : `${mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10} MB`;
	return { size, plan, limit, near: bytes >= max * 0.8 };
}
// Sessions allow writes within their role; the server remains the authority for each call.
export const principal = (me: Me): Principal => ({ ...me, id: null, write: true });

export type App = {
	me: Me | null;
	games: GameListItem[];
	reloadGames: () => void;
	game: Game | null;
	reloadGame: () => void;
	filters: Filters;
	setFilters: (f: Partial<Filters>) => void;
	dashboards: Dashboard[];
	reloadDashboards: () => void;
	segments: SavedSegment[];
	reloadSegments: () => void;
	/** Whether segments holds the game's list yet (it is empty while it loads, too). */
	segmentsLoaded: boolean;
	demoId: string;
	// A visitor on the public demo: the demo game, read only, and nothing that changes it.
	viewer: boolean;
	go: (hash: string) => void;
	theme: string;
	toggleTheme: () => void;
	/** Opens the agent chat with a question in the box to edit and send. Absent where the agent isn't offered. */
	ask?: (question: string) => void;
};
export const AppCtx = createContext<App>(null as unknown as App);
export const useApp = () => useContext(AppCtx);

export function range(f: Filters): { from: string; to: string } {
	if (f.from && f.to) return { from: f.from, to: f.to };
	const to = iso(Date.now());
	return { from: addDays(to, -(f.days - 1)), to };
}

/** "hour" when this chart is to be drawn by the hour: the switch is on, the range is short enough and the metric allows it. */
export function hourlyGrain(f: Filters, def: { hourly?: true }): "hour" | undefined {
	const r = range(f);
	const span = Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86400000) + 1;
	return f.grain === "hour" && def.hourly && span <= MAX_HOURLY_DAYS ? "hour" : undefined;
}

export function query(f: Filters, extra: Record<string, string | null | undefined> = {}): string {
	const p = new URLSearchParams(range(f));
	const picked = {
		platform: f.platform,
		runtime: f.runtime,
		version: f.version,
		country: f.country,
		source: f.source,
		segment: f.segment,
	};
	// extra wins, an empty value included: { segment: "" } asks for all installs whatever the filter bar says.
	for (const [k, v] of Object.entries({ ...picked, ...extra })) if (v) p.set(k, v);
	return p.toString();
}

// --- Explore's address: the whole question is in it (#/g/<id>/explore?m=…&dim=…&seg=…), so a reload or a copied
// link shows the same chart.

/** The metric Explore opens with, and falls back to. */
const EXPLORE_METRIC = "dau";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
// The filter bar's part of the address. An address with none of these keeps the filters already chosen.
const FILTER_KEYS = [
	"days",
	"from",
	"to",
	"platform",
	"runtime",
	"version",
	"country",
	"source",
	"segment",
	"seg",
	"cmp",
	"grain",
];

// An event matcher from the address: checked as the API checks start= and back=, or nothing.
function matcherFrom(text: string | null): Matcher | undefined {
	if (!text || new TextEncoder().encode(text).length > MAX_MATCHER_BYTES) return undefined;
	try {
		return checkMatcher(JSON.parse(text));
	} catch {
		return undefined;
	}
}

function readFilters(p: URLSearchParams): Filters {
	const days = Number(p.get("days"));
	const from = p.get("from") ?? "";
	const to = p.get("to") ?? "";
	const span = Date.parse(to) - Date.parse(from);
	const ranged = DAY_RE.test(from) && DAY_RE.test(to) && span >= 0 && span <= 366 * 86400000;
	const platform = p.get("platform");
	const runtime = p.get("runtime");
	const version = p.get("version") ?? "";
	const country = p.get("country") ?? "";
	const source = p.get("source") ?? "";
	const segment = p.get("segment") ?? "";
	const compared = [...new Set((p.get("seg") ?? "").split(",").filter((id) => NAME.test(id)))];
	return {
		days: Number.isInteger(days) && days >= 1 && days <= 365 ? days : 30,
		...(ranged ? { from, to } : {}),
		platform: isPlatform(platform) ? platform : "",
		runtime: isRuntime(runtime) ? runtime : "",
		version: version.length <= 32 ? version : "",
		country: /^[A-Z]{2}$/.test(country) ? country : "",
		source: NAME.test(source) ? source : "",
		compare: p.get("cmp") === "1",
		grain: p.get("grain") === "hour" ? "hour" : "day",
		segment: NAME.test(segment) ? segment : "",
		segments: p.has("seg") ? compared.slice(0, MAX_COMPARED) : null,
	};
}

/** Explore's question from its address's query. The address can be typed, edited or pasted, so each part is checked
 *  as the API would and anything wrong is left at its default: this never throws. `filters` is null when the address
 *  names no filter, so the ones already chosen stay. `allow` narrows the metrics (the public demo's). */
export function readExplore(
	search: string,
	allow: (m: MetricDef) => boolean = () => true,
): { spec: WidgetSpec; filters: Filters | null } {
	const p = new URLSearchParams(search);
	const m = p.get("m") ?? "";
	// Own keys only: "constructor" is not a metric.
	const asked = Object.hasOwn(METRIC, m) ? METRIC[m] : undefined;
	const def = asked && allow(asked) ? asked : METRIC[EXPLORE_METRIC];
	const spec: WidgetSpec = { metric: def.id };
	const named = (k: string) => {
		const v = p.get(k);
		return v && NAME.test(v) ? v : undefined;
	};
	const field = named("field");
	const dim = def.dims?.find((d) => d === p.get("dim"));
	if (dim && (dim !== "field" || field)) spec.dim = dim;
	if (field && (spec.dim === "field" || def.needs === "field")) spec.field = field;
	const event = p.get("event");
	if (def.event && event && event.length <= 200) spec.event = event;
	const funnel = named("funnel");
	if (def.needs === "funnel" && funnel) spec.funnel = funnel;
	if (def.needs === "retention") {
		const start = matcherFrom(p.get("start"));
		const back = matcherFrom(p.get("back"));
		Object.assign(spec, start && back ? { start, back } : RETENTION_DEFAULT);
	}
	const viz = p.get("viz");
	if (viz && /^[a-z]{1,12}$/.test(viz)) spec.viz = viz;
	return { spec, filters: FILTER_KEYS.some((k) => p.has(k)) ? readFilters(p) : null };
}

/** The query of Explore's address for a question: what readExplore reads back. */
export function exploreQuery(spec: WidgetSpec, f: Filters): string {
	const p = new URLSearchParams({ m: spec.metric });
	const set = (k: string, v: string | null | undefined | false) => {
		if (v) p.set(k, v);
	};
	set("dim", spec.dim);
	set("event", spec.event);
	set("field", spec.field);
	set("funnel", spec.funnel);
	set("start", spec.start && JSON.stringify(spec.start));
	set("back", spec.back && JSON.stringify(spec.back));
	set("viz", spec.viz);
	set("days", String(f.days));
	set("from", f.from && f.to && f.from);
	set("to", f.from && f.to && f.to);
	set("platform", f.platform);
	set("runtime", f.runtime);
	set("version", f.version);
	set("country", f.country);
	set("source", f.source);
	set("segment", f.segment);
	if (f.segments) p.set("seg", f.segments.join(","));
	set("cmp", f.compare && "1");
	set("grain", f.grain === "hour" && "hour");
	return p.toString();
}

/** The dashboard widget that shows what Explore shows: its chart, by the hour if it is drawn so, for the segment it
 *  is narrowed to or the segments it compares. The period and the platform, runtime, version, country and source
 *  filters stay the dashboard's own. */
export function exploreWidget(spec: WidgetSpec, f: Filters): WidgetSpec {
	const def = METRIC[spec.metric];
	const oneLine = !spec.dim && (def.kind === "series" || def.kind === "curve");
	const compared = oneLine && f.segments?.length ? f.segments.slice(0, MAX_COMPARED) : null;
	return {
		...spec,
		w: def.kind === "series" || def.kind === "curve" ? 6 : 12,
		...(hourlyGrain(f, def) ? { grain: "hour" as const } : {}),
		...(compared ? { segments: compared } : f.segment ? { segment: f.segment } : {}),
	};
}

export function csv(columns: string[], rows: (string | number | null)[][], name: string) {
	// Text that a spreadsheet would run as a formula gets a leading apostrophe.
	const safe = (v: string | number) => (typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v));
	const cell = (v: string | number | null) =>
		v === null ? "" : /[",\n]/.test(safe(v)) ? `"${safe(v).replaceAll('"', '""')}"` : safe(v);
	const blob = new Blob([[columns, ...rows].map((r) => r.map(cell).join(",")).join("\n")], { type: "text/csv" });
	const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `${name}.csv` });
	a.click();
	URL.revokeObjectURL(a.href);
}

// Puts the keyboard in a field as it appears: <input ref={focusNow} />. The autofocus attribute is skipped by
// browsers when something already has the focus, which is always the case after a click opened the field.
export const focusNow = (el: HTMLElement | null) => el?.focus();
/** Copies text; rejects when the browser allows neither way. The Clipboard API is missing over plain http and refused in
 *  some embedded browsers, where the older copy of a selected field still works. */
export async function copy(text: string) {
	try {
		await navigator.clipboard.writeText(text);
	} catch {
		const had = document.activeElement as HTMLElement | null;
		const area = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
		area.style.cssText = "position:fixed;top:0;opacity:0";
		document.body.appendChild(area);
		try {
			area.select();
			area.focus({ preventScroll: true });
			if (!document.execCommand("copy")) throw new Error("The browser refused to copy.");
		} finally {
			area.remove();
			had?.focus({ preventScroll: true });
		}
	}
}

export type Bins = {
	unit: Unit;
	bins: { from: number; to: number; n: number }[];
	median: number | null;
	p90: number | null;
	n: number;
	scale: "linear" | "log";
};

/** How far along the bars a value sits (0 to 1): inside its own bar by its position in the bar's range. */
export function along(h: Bins, v: number): number {
	const { bins, scale } = h;
	const k = bins.findIndex((b, i) => v < b.to || i === bins.length - 1);
	const b = bins[k];
	const span = scale === "log" && b.from > 0 && v > 0 ? Math.log(b.to / b.from) : b.to - b.from;
	const into = scale === "log" && b.from > 0 && v > 0 ? Math.log(v / b.from) : v - b.from;
	return (k + Math.max(0, Math.min(1, span > 0 ? into / span : 0.5))) / bins.length;
}

/** A histogram as a table: a label per bar and its share of the values the bars hold (not of all of them, when the
 *  Worker only sorted the first ones). The first and last bars also hold what lies outside the 1st and 99th
 *  percentile, so they read "under" and "and over". `csv` keeps the exact numbers. */
export function binTable(h: Bins, currency: string) {
	const shown = h.bins.reduce((n, b) => n + b.n, 0);
	const last = h.bins.length - 1;
	const whole = h.unit === "count";
	const label = (b: Bins["bins"][number], i: number) => {
		const f = (v: number) => fmt(v, h.unit, currency);
		if (!last) return whole ? f(b.from) : b.from === b.to ? f(b.from) : `${f(b.from)} to ${f(b.to)}`;
		if (i === last) return `${f(b.from)} and over`;
		if (whole) return b.to - b.from === 1 ? f(b.from) : `${f(b.from)} to ${f(b.to - 1)}`;
		return i === 0 ? `under ${f(b.to)}` : `${f(b.from)} to ${f(b.to)}`;
	};
	const share = (b: Bins["bins"][number]) => (shown ? Math.round((b.n / shown) * 1000) / 10 : null);
	return {
		columns: [
			{ key: "range", title: "Range", unit: "text" as const },
			{ key: "n", title: "Count", unit: "count" as const },
			{ key: "share", title: "Share", unit: "percent" as const },
		],
		rows: h.bins.map(
			(b, i): Record<string, string | number | null> => ({
				range: label(b, i),
				n: b.n,
				share: share(b),
			}),
		),
		csv: {
			columns: ["From", "To", "Count", "Share (%)"],
			rows: h.bins.map((b) => [b.from, b.to, b.n, share(b)]),
		},
	};
}

/** A feature matrix: labelled points, x across and y up. */
export type Scatter = {
	points: { key: string; x: number; y: number; n: number }[];
	x: { label: string; unit: Unit };
	y: { label: string; unit: Unit };
};
type Point = Scatter["points"][number];

const median = (v: number[]) => {
	const s = [...v].sort((a, b) => a - b);
	const mid = s.length >> 1;
	return !s.length ? 0 : s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** Where the quadrants meet: the median of each axis, so a game's own habits set what "wide" and "often" mean. */
export const scatterMiddle = (points: Point[]) => ({
	x: median(points.map((p) => p.x)),
	y: median(points.map((p) => p.y)),
});

/** What a point's place says: wide and frequent is core, narrow and frequent is niche power use, wide and rare is tried
 *  once, and narrow and rare is rare. A point on the middle counts as high. */
export const quadrant = (p: Point, mid: { x: number; y: number }) =>
	p.x >= mid.x ? (p.y >= mid.y ? "core" : "tried once") : p.y >= mid.y ? "niche power use" : "rare";

/** A feature matrix as a table, one row per event; `csv` is the same with plain headers. */
export function scatterTable(s: Scatter) {
	const mid = scatterMiddle(s.points);
	return {
		columns: [
			{ key: "key", title: "Event", unit: "text" as const },
			{ key: "reach", title: "Reach", unit: "percent" as const },
			{ key: "frequency", title: "Per active day", unit: "number" as const },
			{ key: "installs", title: "Players", unit: "count" as const },
			{ key: "reading", title: "Reading", unit: "text" as const },
		],
		rows: s.points.map(
			(p): Record<string, string | number | null> => ({
				key: p.key,
				reach: p.x,
				frequency: p.y,
				installs: p.n,
				reading: quadrant(p, mid),
			}),
		),
		csv: {
			columns: ["Event", "Reach (%)", "Frequency (per active day)", "Players", "Reading"],
			rows: s.points.map((p) => [p.key, p.x, p.y, p.n, quadrant(p, mid)]),
		},
	};
}
