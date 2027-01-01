// The public demo's mock adapter. A visitor's screens ask for data the same way a signed-in admin's do, but here
// the answers are canned: fake data made at build time by scripts/demo-data.ts and served as static JSON files.
// No request for data reaches the Worker's API, so the demo never reads a database.
//
// This module finds the canned answer for a request, moves its dates so the demo always ends today, and plays
// a short recording of made-up players on a loop for the Live page.

import type { ErrorStack, StatusGroup } from "../../src/error-types.ts";
import type { RecentPlayer } from "../../src/player-types.ts";

const DAY = 86400000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// The periods and platforms the demo has answers for. Its filter bar offers these and nothing else.
export const DEMO_PERIODS = [7, 14, 30, 90];

export type ReelEvent = {
	dt: number; // milliseconds after the recording starts
	type: string;
	name: string | null;
	status: string | null;
	value: number | null;
	platform: string;
	country: string | null;
	version: string;
	session: string;
};
export type DemoIndex = {
	generated: string; // the day the files were made; dates in them are moved forward from it
	games: unknown; // GET /games
	portfolio: Record<"7" | "30", unknown>; // GET /games/<id>/portfolio?days=7 and ?days=30, by days
	game: { id: string }; // GET /games/<id>
	health: unknown; // GET /games/<id>/health
	segments: { segments: { id: string; name: string }[] }; // GET /games/<id>/segments
	segment_counts: Record<string, unknown>; // GET /games/<id>/segment-count?segment=<id>, by segment
	funnels: { funnels: { id: string; name: string }[] }; // GET /games/<id>/funnels
	errors: { groups: StatusGroup[] }; // GET /games/<id>/errors for the last 90 days; the status and version filters are applied here
	error_details: Record<string, { group: StatusGroup; stacks: ErrorStack[] }>; // GET /games/<id>/errors/<id>, by group id
	players: { players: RecentPlayer[] }; // GET /games/<id>/recent-installs, each answered whole in the players file
	config: unknown; // GET /games/<id>/config: the settings, the rules and the versions
	experiments: unknown; // GET /games/<id>/experiments: each test with its results and verdict
	reelMs: number; // how long the recording of live players runs before it repeats
	reel: ReelEvent[];
};

// Which file holds a request's answer, and under which key. null when the demo has no answer for it, such as a
// filter by country, a hand-picked date range, an hourly chart or a saved segment together with a platform.
export function demoKey(path: string, today: string): { file: string; key: string } | null {
	const url = new URL(path, "http://demo");
	const p = url.searchParams;
	const from = p.get("from");
	const to = p.get("to");
	const segment = p.get("segment");
	if (
		!from ||
		!to ||
		p.get("runtime") ||
		p.get("version") ||
		p.get("country") ||
		p.get("source") ||
		p.get("seg") ||
		p.get("grain")
	)
		return null;
	// A segment's answers are a file of their own, for all platforms; its id names the file, so it must be a plain one.
	if (segment && (p.get("platform") || !/^[a-z0-9_]{1,40}$/.test(segment))) return null;
	const span = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
	const back = Math.round((Date.parse(today) - Date.parse(to)) / DAY);
	// Either the period ending today, or the one just before it (what "compare" asks for).
	if (!DEMO_PERIODS.includes(span) || (back !== 0 && back !== span)) return null;
	const rest = ["dim", "field", "event", "funnel", "start", "back"]
		.flatMap((k) => (p.get(k) ? [`${k}=${p.get(k)}`] : []))
		.join("&");
	return {
		file: segment ? `${span}-segment-${segment}` : `${span}-${p.get("platform") || "all"}`,
		key: `${url.pathname}${back ? "~before" : ""}${rest ? `?${rest}` : ""}`,
	};
}

// A copy of a canned answer with every date and timestamp moved forward by `days`. A time moves by whole days, so one
// from the evening the files were made would be later than a morning visitor's now: it stops at now.
function moved(value: unknown, days: number): unknown {
	if (typeof value === "string") return /^\d{4}-\d{2}-\d{2}$/.test(value) ? iso(Date.parse(value) + days * DAY) : value;
	// A number this size is a time in milliseconds; nothing else in an answer comes near it.
	if (typeof value === "number") return value > 1e12 && value < 1e13 ? Math.min(value + days * DAY, Date.now()) : value;
	if (Array.isArray(value)) return value.map((v) => moved(v, days));
	if (value && typeof value === "object")
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, moved(v, days)]));
	return value;
}

// The Live page's data: the recording, repeated end to end from the start of time, so every visitor sees the
// same players at the same moment and the page never runs dry.
export function demoLive(index: DemoIndex, since: number, now = Date.now()) {
	const { reel, reelMs } = index;
	const between = (from: number, to: number) => {
		const out: (Omit<ReelEvent, "dt"> & { ts: number })[] = [];
		for (let loop = Math.floor(from / reelMs); loop * reelMs <= to; loop++) {
			for (const { dt, ...e } of reel) {
				const ts = loop * reelMs + dt;
				if (ts > from && ts <= to) out.push({ ...e, ts, session: `${e.session}${(loop % 1296).toString(36)}` });
			}
		}
		return out;
	};
	const nowMin = Math.floor(now / 60000);
	const halfHour = between((nowMin - 29) * 60000, now);
	// "Playing now" is whoever appeared in the last run of the recording; a longer look back would count the
	// same players once per repeat.
	const active = new Set(between(now - reelMs, now).map((e) => e.session));
	const stages = new Map<string, Set<string>>();
	for (const e of reel)
		if (e.type === "progress" && e.name) stages.set(e.name, (stages.get(e.name) ?? new Set()).add(e.session));
	return {
		now,
		active_installs: active.size,
		active_sessions: active.size,
		events: between(Math.max(since, now - 120000), now),
		per_minute: Array.from({ length: 30 }, (_, i) => {
			const t = (nowMin - 29 + i) * 60000;
			const minute = halfHour.filter((e) => e.ts >= t && e.ts < t + 60000);
			return { t, events: minute.length, installs: new Set(minute.map((e) => e.session)).size };
		}),
		stages: [...stages]
			.map(([name, who]) => ({ name, n: who.size }))
			.sort((a, b) => b.n - a.n)
			.slice(0, 12),
	};
}

// The Errors page's list: the canned groups, narrowed by what the page asks for (status, regressed, platform, version).
// The period is not applied: the demo's errors are the last 90 days, the longest the filter bar offers.
function demoErrorGroups(index: DemoIndex, p: URLSearchParams): StatusGroup[] {
	const status = p.get("status");
	const platform = p.get("platform");
	const version = p.get("version");
	return index.errors.groups.filter(
		(g) =>
			(!status || g.status === status) &&
			(p.get("regressed") !== "1" || g.regressed) &&
			(!platform || g.platforms.includes(platform)) &&
			(!version || g.versions.some((v) => v.version === version)),
	);
}

const files = new Map<string, Promise<Record<string, unknown>>>();
function file(name: string): Promise<Record<string, unknown>> {
	let loading = files.get(name);
	if (!loading) {
		loading = fetch(`/demo-data/${name}.json`).then((res) => {
			if (!res.ok) throw new Error(`The demo's data did not load (${res.status}).`);
			return res.json() as Promise<Record<string, unknown>>;
		});
		files.set(name, loading);
	}
	return loading;
}

// Answers what the admin's API would, from the canned files.
export async function demoApi<T>(path: string, method = "GET"): Promise<T> {
	if (method !== "GET") throw new Error("This is a demo: nothing here can be changed.");
	const index = (await file("index")) as unknown as DemoIndex;
	const today = iso(Date.now());
	const shift = Math.round((Date.parse(today) - Date.parse(index.generated)) / DAY);
	const [route, search = ""] = path.split("?");
	const game = `/games/${index.game.id}`;
	if (route === "/games") return moved(index.games, shift) as T;
	if (route === `${game}/portfolio`) {
		const days = new URLSearchParams(search).get("days") ?? "7";
		if (days !== "7" && days !== "30") throw new Error("The demo has no data for this view.");
		return moved(index.portfolio[days], shift) as T;
	}
	if (route === game) return moved(index.game, shift) as T;
	if (route === `${game}/health`) return moved(index.health, shift) as T;
	if (route === `${game}/dashboards`) return { dashboards: [] } as T;
	if (route === `${game}/segments`) return moved(index.segments, shift) as T;
	if (route === `${game}/funnels`) return moved(index.funnels, shift) as T;
	if (route === `${game}/config`) return moved(index.config, shift) as T;
	if (route === `${game}/experiments`) return moved(index.experiments, shift) as T;
	// The id comes from the address: an own key only ("constructor" is not a segment).
	const counted = new URLSearchParams(search).get("segment") ?? "";
	if (route === `${game}/segment-count` && Object.hasOwn(index.segment_counts, counted))
		return moved(index.segment_counts[counted], shift) as T;
	if (route === `${game}/errors`)
		return moved({ groups: demoErrorGroups(index, new URLSearchParams(search)) }, shift) as T;
	// The id comes from the address: an own key only ("constructor" is not an error group).
	const group = route.startsWith(`${game}/errors/`) ? route.slice(`${game}/errors/`.length) : null;
	if (group !== null && Object.hasOwn(index.error_details, group)) return moved(index.error_details[group], shift) as T;
	if (route === `${game}/recent-installs`) return moved(index.players, shift) as T;
	const player = route.startsWith(`${game}/installs/`) ? route.slice(`${game}/installs/`.length) : null;
	if (player !== null) {
		const known = await file("players");
		if (Object.hasOwn(known, player)) return moved(known[player], shift) as T;
		throw new Error("The demo knows only the players it lists.");
	}
	if (route === `${game}/live`) return demoLive(index, Number(new URLSearchParams(search).get("since")) || 0) as T;
	const at = demoKey(path, today);
	const answer = at ? (await file(at.file))[at.key] : undefined;
	if (answer === undefined) throw new Error("The demo has no data for this view.");
	return moved(answer, shift) as T;
}
