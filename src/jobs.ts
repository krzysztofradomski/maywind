// The job runner. One cron trigger (every 5 minutes, in wrangler.jsonc) calls runDue, which starts each job in JOBS
// that is due. Where no cron runs (celld dev, another host), POST /api/jobs/run does the same (doc/celld.md).
//
// A tick stays within what one Workers invocation may do on the Free plan: 50 D1 queries (a batch is one) and 50
// fetches. It spends at most TICK_BUDGET, its own job_runs queries included: a job starts only while what is left
// covers its budget, and one that doesn't fit stays due for the next tick. Nor does a tick start a job after 20 s.
// A job never runs twice at once: job_runs.running_since is a lease, taken in one statement, that expires after
// 10 minutes. A failed run is recorded with its error and tried again in the job's next period.

import { gamesAfter } from "./db.ts";
import { reviewExperiments } from "./jobs/experiments.ts";
import { refreshMembers } from "./jobs/members.ts";

const MINUTE = 60_000;
/** D1 queries and fetches one tick may spend: 50 on Workers Free, 5 kept spare. */
const TICK_BUDGET = 45;
/** The runner's own queries for each job it starts: taking the lease, then recording the run. */
const PER_JOB = 2;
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
	/** The UTC hour a daily job's period starts. */
	at?: number;
	/** The most D1 queries (a batch is one) plus fetches one run spends. */
	budget: number;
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
 *  for the day once the last game is visited. One game failing is recorded and the walk goes on.
 *  ponytail: one game per 5-minute tick is at most 288 games a day; past that, the games last in id order are left
 *  out (a new day starts from the first). Paid's 1000 queries a tick would let a run take several games. */
export function perGame(
	name: string,
	at: number,
	budget: number,
	work: (env: Env, game: string, now: number) => Promise<string>,
): Job {
	const job: Job = {
		name,
		every: 24 * 60,
		at,
		budget: budget + GAME_STEP,
		async run(env, now) {
			const day = new Date(periodStart(job, now)).toISOString().slice(0, 10);
			const key = `cursor:${name}`;
			const [game, next] = await gamesAfter(env.DB, key, day);
			if (!game) return `every game done for ${day}`;
			// Moved first, so a game that keeps failing can't hold the walk up.
			await putSetting(env.DB, key, `${day}:${game}`);
			const more = next !== undefined;
			try {
				return { outcome: `${game}: ${await work(env, game, now)}`, more };
			} catch (error) {
				const outcome = `${game}: ${String(error)}`;
				return { outcome, more, error: outcome };
			}
		},
	};
	return job;
}

/** The registry. A small job that must run often goes first: in a tick it is started before a big one fills it. */
export const JOBS: Job[] = [
	// Segment membership for config rules and experiment audiences: one read of the saved segments, one batch.
	perGame("segment-members", 2, 2, async (env, game) => `${await refreshMembers(env, game)} memberships`),
	// The experiment review: at worst 38 queries (the test measures it), and 2 more when it writes the live config
	// again first.
	perGame("experiment-review", 4, 40, async (env, game, now) => `${await reviewExperiments(env, game, now)} actions`),
];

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
	const ran: { name: string; ok: boolean; outcome: string }[] = [];
	for (const job of JOBS) {
		const last = lastRun.get(job.name) ?? null;
		if (only ? job.name !== only : !due(job, last, now)) continue;
		if (Date.now() - started >= WALL_MS) break;
		if (job.budget + PER_JOB > left) continue;
		left--;
		if (!(await takeLease(env.DB, job.name, last, now))) continue;
		left -= job.budget + 1;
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
