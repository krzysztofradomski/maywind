// The status page's data. checkComponents is the heartbeat's probe (src/jobs/status.ts runs it every 5 minutes and
// records it with beat); statusPage reads 90 days of those records back, with the incident notes, for GET /status.json
// (serveStatus). Deployment-wide, and it says nothing of any game: no names, no counts.
//
// The heartbeat adds each check to its component's row for the day (status_days), so the page reads one row per
// component and day, never the beats. A due 5-minute slot without a passed check counts as down once the component has
// been checked before that slot (its age is its earliest check): when the cron stops, heartbeats stop, and a missing
// heartbeat must never read as up. Before its first check a component is simply not known.

import { COMPONENTS, type Component, type StatusDay, type StatusNote, type StatusPage } from "./status-shape.ts";

export type { StatusPage } from "./status-shape.ts";

const SLOT = 5 * 60_000;
const DAY = 24 * 60 * 60_000;
const HISTORY_DAYS = 90;
/** The latest check counts as current for this long: three missed heartbeats read as down. */
const FRESH = 3 * SLOT;
const KEY = "status:probe";
/** How long the probe's key lasts, in seconds: an hour and 5 minutes, so it is written about once an hour. */
const PROBE_TTL = 65 * 60;
/** The setting that makes the page public: "public", or unset. */
export const STATUS_SETTING = "status_page";
/** Notes the page shows: every open one, and the resolved ones of the last 90 days, at most this many. */
const NOTES_SHOWN = 50;

export type Check = { component: Component; ok: boolean; ms: number };

async function timed(component: Component, probe: () => Promise<unknown>): Promise<Check> {
	const began = Date.now();
	let ok = true;
	try {
		await probe();
	} catch {
		ok = false;
	}
	return { component, ok, ms: Date.now() - began };
}

/** Checks each component, one after the other: config reads the KV key status:probe, and intake writes it when it is
 *  missing (it lasts a little over an hour, so 288 beats a day make about 24 of Free's 1000 KV writes, not 288) and
 *  passes while that read and write work. admin runs SELECT 1 on D1 and jobs writes job_runs (it touches the status
 *  job's own row), email and ai are there when their binding is (nothing is sent and no model is called) and are left
 *  out of the answer when it isn't, so a deployment without email shows no email row. A failed probe is a check that
 *  failed, never a throw. D1 queries: 2. */
export async function checkComponents(env: Env): Promise<Check[]> {
	let stored: string | null = null;
	const config = await timed("config", async () => {
		stored = await env.KEYS.get(KEY);
	});
	const intake = await timed("intake", async () => {
		if (!config.ok) throw new Error("the key store refused a read");
		if (stored === null) await env.KEYS.put(KEY, String(Date.now()), { expirationTtl: PROBE_TTL });
	});
	const checks = [
		intake,
		config,
		await timed("admin", () => env.DB.prepare("SELECT 1").first()),
		await timed("jobs", () =>
			env.DB.prepare("UPDATE job_runs SET duration_ms = duration_ms WHERE name = 'status'").run(),
		),
	];
	const bound = (name: string) => Reflect.get(env, name) !== undefined;
	if (bound("EMAIL")) checks.push({ component: "email", ok: true, ms: 0 });
	// The agent's model: the binding, or a provider at AI_BASE_URL (src/agent.ts binding(), not imported to keep this
	// module light). Configured is all that is checked: a call would spend tokens.
	if (bound("AI") || env.AI_BASE_URL) checks.push({ component: "ai", ok: true, ms: 0 });
	return checks;
}

/** The slot `ts` falls in, as the time it started. */
const slotOf = (ts: number) => Math.floor(ts / SLOT) * SLOT;

/** The notes a reader sees: open ones first (newest first), then those resolved in the last 90 days. */
export const notesQuery = (db: D1Database, now: number) =>
	db
		.prepare(
			`SELECT id, ts, title, body, resolved_at FROM status_notes WHERE resolved_at IS NULL OR resolved_at >= ?
			ORDER BY resolved_at IS NOT NULL, COALESCE(resolved_at, ts) DESC, id DESC LIMIT ?`,
		)
		.bind(now - HISTORY_DAYS * DAY, NOTES_SHOWN);

/** The day (UTC, YYYY-MM-DD) `ts` falls in. */
const dayOf = (ts: number) => new Date(ts).toISOString().slice(0, 10);

/** The statements that record one heartbeat: for each check, an upsert of its component's row for the day of the slot
 *  `now` falls in. A new slot adds to the day's count; the same slot again replaces its answer and counts once; an
 *  older slot than the day's latest changes nothing. One statement per component, run as one batch. */
export function beat(db: D1Database, checks: Check[], now: number): D1PreparedStatement[] {
	const slot = slotOf(now);
	return checks.map((c) =>
		db
			.prepare(
				`INSERT INTO status_days (day, component, up, first_ts, last_ts, last_ok) VALUES (?1, ?2, ?3, ?4, ?4, ?3)
				ON CONFLICT (day, component) DO UPDATE SET
					up = up + CASE WHEN excluded.last_ts > last_ts THEN excluded.up
						WHEN excluded.last_ts = last_ts THEN excluded.up - last_ok ELSE 0 END,
					last_ok = CASE WHEN excluded.last_ts >= last_ts THEN excluded.last_ok ELSE last_ok END,
					last_ts = MAX(last_ts, excluded.last_ts)`,
			)
			.bind(dayOf(slot), c.component, c.ok ? 1 : 0, slot),
	);
}

type DayRow = { component: Component; day: string; up: number; first_ts: number; last_ts: number; last_ok: number };

/** The slots of [from, to) that are over as of `now` (a slot is over a slot after it starts), from the first slot
 *  starting at or after `from`. */
function slotsDue(from: number, to: number, now: number): number {
	const first = Math.ceil(from / SLOT) * SLOT;
	const last = Math.min(to - SLOT, slotOf(now - SLOT));
	return last < first ? 0 : (last - first) / SLOT + 1;
}

/** The first day the page shows, and today. */
function daysShown(now: number): [number, number] {
	const today = Math.floor(now / DAY) * DAY;
	return [today - (HISTORY_DAYS - 1) * DAY, today];
}

/** The page's two reads: the last 90 days' rows (at most 6 components by 90 days, by the key's range on day), and the
 *  notes. */
function pageStatements(db: D1Database, now: number): D1PreparedStatement[] {
	const [since, today] = daysShown(now);
	return [
		db
			.prepare("SELECT component, day, up, first_ts, last_ts, last_ok FROM status_days WHERE day >= ?1 AND day <= ?2")
			.bind(dayOf(since), dayOf(today)),
		notesQuery(db, now),
	];
}

/** The page from its two reads. A day's due slots run from midnight, or from the component's first check (its age)
 *  on the day it began; slots without a passed check are down. A component reads up while its latest check passed and
 *  is at most 15 minutes old. */
function pageOf(rows: DayRow[], notes: StatusNote[], now: number): StatusPage {
	const [since] = daysShown(now);
	const days = new Map<Component, Map<string, DayRow>>();
	for (const row of rows) {
		const own = days.get(row.component) ?? new Map<string, DayRow>();
		own.set(row.day, row);
		days.set(row.component, own);
	}
	const components = COMPONENTS.filter((name) => days.has(name)).map((name) => {
		const own = [...(days.get(name) as Map<string, DayRow>).values()];
		const byDay = new Map(own.map((r) => [r.day, r]));
		const born = Math.min(...own.map((r) => r.first_ts));
		const list: StatusDay[] = [];
		for (let i = 0; i < HISTORY_DAYS; i++) {
			const start = since + i * DAY;
			const day = dayOf(start);
			const checks = slotsDue(Math.max(start, born), start + DAY, now);
			list.push({ day, up: Math.min(byDay.get(day)?.up ?? 0, checks), checks });
		}
		const latest = own.reduce((a, b) => (b.last_ts > a.last_ts ? b : a));
		const up = latest.last_ok === 1 && now - latest.last_ts <= FRESH;
		return { name, now: up ? ("up" as const) : ("down" as const), days: list };
	});
	return { components, notes };
}

/** The last 90 days of each component that has ever been checked, and the notes: one batch of two reads. */
export async function statusPage(db: D1Database, now: number): Promise<StatusPage> {
	const [rows, notes] = await db.batch(pageStatements(db, now));
	return pageOf(rows.results as DayRow[], notes.results as StatusNote[], now);
}

const settingQuery = (db: D1Database) => db.prepare("SELECT value FROM settings WHERE key = ?").bind(STATUS_SETTING);

/** How long the edge keeps what /status.json and /status/ answer, the 404 included. */
const CACHE_SECONDS = 60;
const cacheControl = { "cache-control": `public, max-age=${CACHE_SECONDS}` };
const notFound = () => Response.json({ error: "Not found." }, { status: 404, headers: cacheControl });

/** The edge cache: caches.default on Workers (per location); none in Node, where the unit tests may put one in place. */
export function edgeCache(): Cache | undefined {
	// Read off globalThis: the tests' type check sees the browser's CacheStorage, which has no `default`. What Workers
	// put there is their CacheStorage, whose `default` is a Cache, hence the cast.
	const storage: unknown = Reflect.get(globalThis, "caches");
	return storage && typeof storage === "object" && "default" in storage ? (storage.default as Cache) : undefined;
}
/** The cache's keys for an origin: the JSON, and whether the page's files may be served. */
const cacheKey = (origin: string, json: boolean) => `${origin}${json ? "/status.json" : "/status/"}`;

/** /status.json: never on the demo's hostname; on STATUS_HOST (when set) always; elsewhere while the setting makes the
 *  page public. One D1 batch: the setting (unless on STATUS_HOST), the days and the notes. */
async function statusJson(env: Env, url: URL, isDemo: boolean): Promise<Response> {
	if (isDemo) return notFound();
	const own = Boolean(env.STATUS_HOST) && url.hostname === env.STATUS_HOST;
	const now = Date.now();
	const reads = pageStatements(env.DB, now);
	const results = await env.DB.batch(own ? reads : [settingQuery(env.DB), ...reads]);
	if (!own && (results.shift()?.results[0] as { value: string } | undefined)?.value !== "public") return notFound();
	const [rows, notes] = results;
	return Response.json(pageOf(rows.results as DayRow[], notes.results as StatusNote[], now), {
		headers: cacheControl,
	});
}

/** Whether the page's files may be served here, by the same rules: a 404, or a 200 that says so. One D1 query at most. */
async function statusGate(env: Env, url: URL, isDemo: boolean): Promise<Response> {
	if (isDemo) return notFound();
	if (env.STATUS_HOST && url.hostname === env.STATUS_HOST) return new Response("visible", { headers: cacheControl });
	const row = await settingQuery(env.DB).first<{ value: string }>();
	return row?.value === "public" ? new Response("visible", { headers: cacheControl }) : notFound();
}

/** Answers /status.json and /status/*. What it decides is kept in the edge cache for a minute per host and path (the
 *  JSON, or whether the files may be served; a 404 too), so an uncached public load costs at most one D1 batch a
 *  minute per location, however often the page is polled. */
export async function serveStatus(req: Request, env: Env, url: URL, isDemo: boolean): Promise<Response> {
	const json = url.pathname === "/status.json";
	const key = cacheKey(url.origin, json);
	const cache = edgeCache();
	let answer = await cache?.match(key);
	if (!answer) {
		answer = json ? await statusJson(env, url, isDemo) : await statusGate(env, url, isDemo);
		await cache?.put(key, answer.clone());
	}
	return json || answer.status === 404 ? answer : env.ASSETS.fetch(req);
}

/** Forgets what the edge cache keeps for this origin's status page, after the setting changed: here at once, at other
 *  locations within a minute. */
export async function forgetStatus(origin: string): Promise<void> {
	const cache = edgeCache();
	if (cache) await Promise.all([cache.delete(cacheKey(origin, true)), cache.delete(cacheKey(origin, false))]);
}
