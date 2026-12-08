// The status page's data. checkComponents is the heartbeat's probe (src/jobs/status.ts runs it every 5 minutes and
// records it); statusPage reads 90 days of those records back, with the incident notes, for GET /status.json and the
// admin's Settings. Deployment-wide, and it says nothing of any game: no names, no counts.
//
// A check is recorded per 5-minute slot. A slot with no check counts as down once the component has been checked
// before that slot (its age is its earliest check): when the cron stops, heartbeats stop, and a missing heartbeat must
// never read as up. Before its first check a component is simply not known.

import { getSetting } from "./jobs.ts";
import { COMPONENTS, type Component, type StatusDay, type StatusNote, type StatusPage } from "./status-shape.ts";

export type { StatusPage } from "./status-shape.ts";

const SLOT = 5 * 60_000;
const DAY = 24 * 60 * 60_000;
export const HISTORY_DAYS = 90;
/** The latest check counts as current for this long: three missed heartbeats read as down. */
const FRESH = 3 * SLOT;
const KEY = "status:probe";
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

/** Checks each component, one after the other: intake writes the KV key status:probe and config reads it back, admin
 *  runs SELECT 1 on D1 and jobs writes job_runs (it touches the status job's own row), email and ai are there when
 *  their binding is (nothing is sent and no model is called) and are left out of the answer when it isn't, so a
 *  deployment without email shows no email row. A failed probe is a check that failed, never a throw. D1 queries: 2. */
export async function checkComponents(env: Env): Promise<Check[]> {
	const checks = [
		await timed("intake", () => env.KEYS.put(KEY, String(Date.now()), { expirationTtl: 60 })),
		await timed("config", () => env.KEYS.get(KEY)),
		await timed("admin", () => env.DB.prepare("SELECT 1").first()),
		await timed("jobs", () =>
			env.DB.prepare("UPDATE job_runs SET duration_ms = duration_ms WHERE name = 'status'").run(),
		),
	];
	const bound = (name: string) => Reflect.get(env, name) !== undefined;
	if (bound("EMAIL")) checks.push({ component: "email", ok: true, ms: 0 });
	if (bound("AI")) checks.push({ component: "ai", ok: true, ms: 0 });
	return checks;
}

/** The slot `ts` falls in, as the time it started. */
export const slotOf = (ts: number) => Math.floor(ts / SLOT) * SLOT;

/** The notes a reader sees: open ones first (newest first), then those resolved in the last 90 days. */
export const notesQuery = (db: D1Database, now: number) =>
	db
		.prepare(
			`SELECT id, ts, title, body, resolved_at FROM status_notes WHERE resolved_at IS NULL OR resolved_at >= ?
			ORDER BY resolved_at IS NOT NULL, COALESCE(resolved_at, ts) DESC, id DESC LIMIT ?`,
		)
		.bind(now - HISTORY_DAYS * DAY, NOTES_SHOWN);

type DayRow = { component: Component; day: string; up: number; first: number };
type LastRow = { component: Component; ok: number; ts: number };

/** The slots of [from, to) that are over as of `now` (a slot is over a slot after it starts), from the first slot
 *  starting at or after `from`. */
function slotsDue(from: number, to: number, now: number): number {
	const first = Math.ceil(from / SLOT) * SLOT;
	const last = Math.min(to - SLOT, slotOf(now - SLOT));
	return last < first ? 0 : (last - first) / SLOT + 1;
}

/** The last 90 days of each component that has ever been checked, and the notes. One batch of three reads: the checks
 *  summed per component and day by the database (rows are never walked here), each component's latest check, and the
 *  notes. */
export async function statusPage(db: D1Database, now: number): Promise<StatusPage> {
	const today = Math.floor(now / DAY) * DAY;
	const since = today - (HISTORY_DAYS - 1) * DAY;
	const [perDay, latest, notes] = await db.batch([
		db
			.prepare(
				`SELECT component, date(ts / 1000, 'unixepoch') AS day, SUM(ok) AS up, MIN(ts) AS first FROM status_checks
				WHERE ts >= ?1 AND ts <= ?2 GROUP BY 1, 2`,
			)
			.bind(since, now),
		db
			.prepare("SELECT component, ok, MAX(ts) AS ts FROM status_checks WHERE ts >= ?1 AND ts <= ?2 GROUP BY 1")
			.bind(now - 4 * FRESH, now),
		notesQuery(db, now),
	]);
	const days = new Map<Component, Map<string, DayRow>>();
	for (const row of perDay.results as DayRow[]) {
		const own = days.get(row.component) ?? new Map<string, DayRow>();
		own.set(row.day, row);
		days.set(row.component, own);
	}
	const last = new Map((latest.results as LastRow[]).map((r) => [r.component, r]));
	const components = COMPONENTS.filter((name) => days.has(name)).map((name) => {
		const own = days.get(name) as Map<string, DayRow>;
		// The component's age: its earliest check. Slots before it are not known; slots after it that have no check are down.
		const born = Math.min(...[...own.values()].map((r) => r.first));
		const list: StatusDay[] = [];
		for (let i = 0; i < HISTORY_DAYS; i++) {
			const start = since + i * DAY;
			const day = new Date(start).toISOString().slice(0, 10);
			const checks = slotsDue(Math.max(start, born), start + DAY, now);
			list.push({ day, up: Math.min(own.get(day)?.up ?? 0, checks), checks });
		}
		const seen = last.get(name);
		return { name, now: seen?.ok === 1 && now - seen.ts <= FRESH ? ("up" as const) : ("down" as const), days: list };
	});
	return { components, notes: notes.results as StatusNote[] };
}

/** Whether this request may see the status page: never on the demo's hostname, otherwise on STATUS_HOST (when set) or
 *  whenever the setting makes it public. */
export async function statusVisible(env: Env, url: URL, isDemo: boolean): Promise<boolean> {
	if (isDemo) return false;
	if (env.STATUS_HOST && url.hostname === env.STATUS_HOST) return true;
	return (await getSetting(env.DB, STATUS_SETTING)) === "public";
}
