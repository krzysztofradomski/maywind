// The job runner. One cron trigger (every 5 minutes, in wrangler.jsonc) calls runDue, which starts each job in JOBS
// that is due. Where no cron runs (celld dev, another host), POST /api/jobs/run does the same (doc/celld.md).
//
// A tick stays within what one Workers invocation may do on the Free plan: 50 D1 queries (a batch is one) and 50
// fetches, two separate limits. It spends at most TICK_BUDGET queries, its own job_runs queries included, and
// TICK_FETCHES fetches: a job starts only while what is left of both covers its budget and its fetches, and one that
// doesn't fit stays due for the next tick. Nor does a tick start a job after 20 s.
// The jobs don't fit one tick together. The pinned ones (the status heartbeat, then the fast alerts) start first on
// every tick, as a missed heartbeat reads as down and a fast alert promises 5 minutes. The rest take turns: each tick
// goes on with the unpinned job its 5-minute period number points at (the period mod their number), then the others in
// registry order, wrapping around. Every unpinned job fits a tick after the pinned ones (the test checks it), so with
// every job due each one starts within JOBS.length ticks.
// A job never runs twice at once: job_runs.running_since is a lease, taken in one statement, that expires after
// 10 minutes. A failed run is recorded with its error and tried again in the job's next period.

import { exportGamesAfter, gamesAfter } from "./db.ts";
import { runAlerts } from "./jobs/alerts.ts";
import { reviewExperiments } from "./jobs/experiments.ts";
import {
	EXPORT_AT,
	exportDayOf,
	exportGame,
	queueDay,
	RUN_PAGES,
	readExport,
	type Sizes,
	WORK_BUDGET,
} from "./jobs/export.ts";
import { FX_AT, FX_BUDGET, runFx } from "./jobs/fx.ts";
import { refreshMembers } from "./jobs/members.ts";
import { BUDGET as PRUNE_BUDGET, runPrune } from "./jobs/prune.ts";
import { runReports } from "./jobs/reports.ts";
import { runStatus } from "./jobs/status.ts";

const MINUTE = 60_000;
/** D1 queries one tick may spend: 50 on Workers Free, 5 kept spare. */
export const TICK_BUDGET = 45;
/** Fetches (deliveries to channels) one tick may spend: 50 on Workers Free, 5 kept spare. */
export const TICK_FETCHES = 45;
/** The runner's own queries for each job it starts: taking the lease, then recording the run. */
export const PER_JOB = 2;
/** A tick starts no new job after this much wall time. */
const WALL_MS = 20_000;
/** A lease older than this belongs to a run that died. */
const LEASE_MS = 10 * MINUTE;

/** What a run did, in one line. A job that visits one game per run says `more` while games are left (it stays due),
 *  and `error` when that game failed (the walk goes on). */
type Ran = string | { outcome: string; more: boolean; error?: string };

export type Job = {
	name: string;
	/** Minutes between runs. Periods start at midnight UTC (or at `at`), so an hourly job runs on the hour. */
	every: number;
	/** The UTC hour a daily job's period starts (a fraction for minutes past it: 16.5 is 16:30). */
	at?: number;
	/** The most D1 queries (a batch is one) one run spends. */
	budget: number;
	/** The most fetches one run spends; none when left out. */
	fetches?: number;
	/** Starts first on every tick, before the rotation (in registry order). */
	pinned?: true;
	run(env: Env, now: number): Promise<Ran>;
};

/** When the period `now` falls in started: every `every` minutes from midnight UTC, shifted to `at` o'clock. */
function periodStart(job: Job, now: number): number {
	const length = job.every * MINUTE;
	const offset = (job.at ?? 0) * 60 * MINUTE;
	return Math.floor((now - offset) / length) * length + offset;
}

/** A job is due when it hasn't finished a run in the current period (or ever). */
export function due(job: Job, last: number | null, now: number): boolean {
	return last === null || last < periodStart(job, now);
}

/** Queries a per-game run spends on top of its work: finding the next game and moving the cursor. */
const GAME_STEP = 2;

/** A daily job that does `work` for one game per run, `budget` being that work's own worst case. It walks the games
 *  in id order across ticks, keeping its place in settings (cursor:<name> = <period's day>:<last game>), and is done
 *  for the day once the last game is visited. One game failing is recorded and the walk goes on. Work that isn't
 *  finished with a game says `more`: the walk puts its place back, so the next run visits that game again. That costs
 *  one more query, which such work counts in its budget.
 *  ponytail: one game per 5-minute tick is at most 288 games a day; past that, the games last in id order are left
 *  out (a new day starts from the first). Paid's 1000 queries a tick would let a run take several games. */
export function perGame(
	name: string,
	at: number,
	budget: number,
	work: (env: Env, game: string, now: number) => Promise<string | { outcome: string; more: true }>,
): Job {
	const job: Job = {
		name,
		every: 24 * 60,
		at,
		budget: budget + GAME_STEP,
		async run(env, now) {
			const day = new Date(periodStart(job, now)).toISOString().slice(0, 10);
			const key = `cursor:${name}`;
			const { games, after } = await gamesAfter(env.DB, key, day);
			const [game, next] = games;
			if (!game) return `every game done for ${day}`;
			// Moved first, so a game that keeps failing (or a run that dies) can't hold the walk up.
			await putSetting(env.DB, key, `${day}:${game}`);
			const more = next !== undefined;
			try {
				const done = await work(env, game, now);
				if (typeof done === "string") return { outcome: `${game}: ${done}`, more };
				await putSetting(env.DB, key, after ? `${day}:${after}` : null);
				return { outcome: `${game}: ${done.outcome}`, more: true };
			} catch (error) {
				const outcome = `${game}: ${String(error)}`;
				return { outcome, more, error: outcome };
			}
		},
	};
	return job;
}

/** An alert job (src/jobs/alerts.ts): checks the `cadence` alerts not checked in its current period, as many as its
 *  budget and fetches cover. */
function alertJob(
	name: string,
	cadence: "fast" | "daily",
	every: number,
	at: number | undefined,
	budget: number,
	fetches: number,
): Job {
	const job: Job = {
		name,
		every,
		...(at === undefined ? {} : { at }),
		budget,
		fetches,
		run: (env, now) => runAlerts(env, now, cadence, periodStart(job, now), budget, fetches),
	};
	return job;
}

/** The registry: the pinned jobs first, then the rotation's, in the order a tick goes through them from the one it
 *  starts with. Each unpinned job fits a tick after the pinned ones (the test checks it): their budgets, PER_JOB for
 *  each and the read of job_runs within TICK_BUDGET. */
export const JOBS: Job[] = [
	// The status heartbeat (src/jobs/status.ts): the probes' SELECT 1 (1) and job_runs write (1), then one batch of the
	// rows (1). KV: a get, and a put at most hourly. Pinned: a missed slot reads as down on the status page.
	{ name: "status", every: 5, budget: 3, pinned: true, run: runStatus },
	// 1 read of the due alerts, then the worst fast alert: a threshold over 1h (2), its state written before sending
	// (1), the deliveries' records (1) and the From address (1). 3 channels each for two alerts.
	{ ...alertJob("alerts-fast", "fast", 5, undefined, 6, 6), pinned: true },
	// 1 read, then the worst daily alert: a regressed error or a change (6), its state (1), the deliveries' records
	// (1) and the From address (1). 3 channels each for four alerts.
	alertJob("alerts-daily", "daily", 24 * 60, 1, 10, 12),
	// Segment membership for config rules and experiment audiences: one read of the saved segments, one batch.
	perGame("segment-members", 2, 2, async (env, game) => `${await refreshMembers(env, game)} memberships`),
	// The experiment review: at worst 17 queries and a notice to 3 channels (src/jobs/experiments.ts; the test
	// measures it).
	{
		...perGame(
			"experiment-review",
			4,
			17,
			async (env, game, now) => `${await reviewExperiments(env, game, now)} actions`,
		),
		fetches: 3,
	},
	// Reports (src/jobs/reports.ts): 1 read of every report, then two at most, each reserving the claim of its slot (1),
	// its rendering (8, the test measures it), the batch that records its deliveries (1) and the From address (1):
	// 1 + 2 * 11 = 23, so it fits after the pinned jobs. 3 channels each for two reports: 6 fetches.
	{ name: "reports", every: 5, budget: 23, fetches: 6, run: (env, now) => runReports(env, now, 23, 6) },
	// Housekeeping (src/jobs/prune.ts): chunked deletes of old rows and of the events past each game's retention, 20
	// queries at most; `more` while a chunk was full.
	{ name: "prune", every: 24 * 60, at: 3, budget: PRUNE_BUDGET, run: runPrune },
	exportJob(),
	// Exchange rates (src/jobs/fx.ts), after the ECB publishes: the read of its settings, then one batch of rates. One
	// fetch of the ECB's file, and none while no reporting currency is set.
	{ name: "fx", every: 24 * 60, at: FX_AT, budget: FX_BUDGET, fetches: 1, run: (env) => runFx(env) },
];

/** The daily export (src/jobs/export.ts): one read of its settings, then, unless it is off, yesterday queued for every
 *  selected game (once a day), and a walk over the games that still have an export cursor, one game's files a run
 *  (WORK_BUDGET, RUN_PAGES uploads at most). A game that isn't done keeps its cursor and gets another turn after the
 *  others: the walk starts a new pass while the period's `again` flag is set, so one game's backlog never holds up
 *  the games after it, and a game whose run throws is tried once a pass, not on every tick. */
export function exportJob(sizes: Sizes = {}): Job {
	const job: Job = {
		name: "export",
		every: 24 * 60,
		at: EXPORT_AT,
		// The settings read, the queue's batch, two lookups, the again read, the restart's delete, the cursor's write,
		// and one game's work, whose last query is the again write or read.
		budget: 1 + 1 + 5 + WORK_BUDGET,
		fetches: RUN_PAGES,
		async run(env, now) {
			const s = await readExport(env.DB);
			if (s.target === "off") return "export is off";
			const yesterday = exportDayOf(now);
			await queueDay(env.DB, s, yesterday);
			const day = new Date(periodStart(job, now)).toISOString().slice(0, 10);
			const key = "cursor:export";
			const again = `${key}:again`;
			let games = await exportGamesAfter(env.DB, key, day, yesterday);
			if (!games[0]) {
				// The end of a pass: another starts only while a game in it was left unfinished.
				if ((await getSetting(env.DB, again)) !== day) return `every game done for ${day}`;
				await env.DB.prepare("DELETE FROM settings WHERE key IN (?1, ?2)").bind(key, again).run();
				games = await exportGamesAfter(env.DB, key, day, yesterday);
				if (!games[0]) return `every game done for ${day}`;
			}
			const [game, next] = games;
			// Moved first, so a game that keeps failing (or a run that dies) can't hold the walk up.
			await putSetting(env.DB, key, `${day}:${game}`);
			const more = async () => next !== undefined || (await getSetting(env.DB, again)) === day;
			try {
				const done = await exportGame(env, s, game, now, sizes);
				if (typeof done === "string") return { outcome: `${game}: ${done}`, more: await more() };
				await putSetting(env.DB, again, day);
				return { outcome: `${game}: ${done.outcome}`, more: true };
			} catch (error) {
				const outcome = `${game}: ${String(error)}`;
				return { outcome, more: await more(), error: outcome };
			}
		},
	};
	return job;
}

/** A tick's order: the pinned jobs, then from the unpinned job its 5-minute period points at, the rest in registry
 *  order, wrapping around. */
function rotation(now: number): Job[] {
	const turns = JOBS.filter((j) => !j.pinned);
	const first = turns.length ? Math.floor(now / (5 * MINUTE)) % turns.length : 0;
	return [...JOBS.filter((j) => j.pinned), ...turns.slice(first), ...turns.slice(0, first)];
}

/** Starts each due job (or only the one named, due or not) as `now`, within the tick's budget and wall time. Returns
 *  what each started job did; a job skipped (running elsewhere, no budget or time left) isn't listed. */
export async function runDue(
	env: Env,
	now: number,
	only?: string,
): Promise<{ name: string; ok: boolean; outcome: string }[]> {
	const started = Date.now();
	const { results } = await env.DB.prepare("SELECT name, last_run FROM job_runs").all<{
		name: string;
		last_run: number | null;
	}>();
	const lastRun = new Map(results.map((r) => [r.name, r.last_run]));
	let left = TICK_BUDGET - 1;
	let fetchesLeft = TICK_FETCHES;
	const ran: { name: string; ok: boolean; outcome: string }[] = [];
	for (const job of rotation(now)) {
		const last = lastRun.get(job.name) ?? null;
		if (only ? job.name !== only : !due(job, last, now)) continue;
		if (Date.now() - started >= WALL_MS) break;
		if (job.budget + PER_JOB > left || (job.fetches ?? 0) > fetchesLeft) continue;
		left--;
		if (!(await takeLease(env.DB, job.name, last, now))) continue;
		left -= job.budget + 1;
		fetchesLeft -= job.fetches ?? 0;
		const begun = Date.now();
		let result: { outcome: string; more: boolean; error?: string };
		try {
			const r = await job.run(env, now);
			result = typeof r === "string" ? { outcome: r, more: false } : r;
		} catch (error) {
			result = { outcome: String(error), more: false, error: String(error) };
		}
		if (result.error) console.error(JSON.stringify({ message: "job failed", job: job.name, error: result.error }));
		await env.DB.prepare(
			`UPDATE job_runs SET last_run = CASE WHEN ?2 THEN last_run ELSE ?3 END,
				last_ok = CASE WHEN ?4 IS NULL THEN ?3 ELSE last_ok END, last_error = ?4, duration_ms = ?5, running_since = NULL
			WHERE name = ?1 AND running_since = ?3`,
		)
			.bind(job.name, result.more ? 1 : 0, now, result.error ?? null, Date.now() - begun)
			.run();
		ran.push({ name: job.name, ok: !result.error, outcome: result.outcome });
	}
	return ran;
}

// Takes the job's lease as `now`, in one statement: only when no run holds it (or the one that does started more than
// 10 minutes ago), and only when no other runner finished the job since this one read `last`. False when not taken.
async function takeLease(db: D1Database, name: string, last: number | null, now: number): Promise<boolean> {
	const { meta } = await db
		.prepare(
			`INSERT INTO job_runs (name, running_since) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET running_since = ?2
			WHERE (running_since IS NULL OR running_since < ?3) AND last_run IS ?4`,
		)
		.bind(name, now, now - LEASE_MS, last)
		.run();
	return meta.changes === 1;
}

/** Each job with its schedule, its last run and whether it is due as of `now`: what GET /api/jobs shows. */
export async function listJobs(db: D1Database, now: number) {
	const { results } = await db
		.prepare("SELECT name, last_run, last_ok, last_error, duration_ms, running_since FROM job_runs")
		.all<{
			name: string;
			last_run: number | null;
			last_ok: number | null;
			last_error: string | null;
			duration_ms: number | null;
			running_since: number | null;
		}>();
	return JOBS.map((job) => {
		const row = results.find((r) => r.name === job.name);
		return {
			name: job.name,
			every: job.every,
			at: job.at ?? null,
			budget: job.budget,
			fetches: job.fetches ?? 0,
			last_run: row?.last_run ?? null,
			last_ok: row?.last_ok ?? null,
			last_error: row?.last_error ?? null,
			duration_ms: row?.duration_ms ?? null,
			running_since: row?.running_since ?? null,
			due: due(job, row?.last_run ?? null, now),
		};
	});
}

/** A deployment-wide setting, or null when unset. */
export async function getSetting(db: D1Database, key: string): Promise<string | null> {
	const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
	return row?.value ?? null;
}

/** Sets a deployment-wide setting; null removes it. */
export async function putSetting(db: D1Database, key: string, value: string | null): Promise<void> {
	await (value === null
		? db.prepare("DELETE FROM settings WHERE key = ?").bind(key)
		: db
				.prepare(
					"INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
				)
				.bind(key, value)
	).run();
}
