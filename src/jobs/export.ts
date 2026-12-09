// The daily export (src/jobs.ts): at 02:00 UTC, each selected game's events of the day before, and the installs first
// seen that day, go to the studio's own bucket as gzipped NDJSON, ready for BigQuery, DuckDB or ClickHouse:
//   <prefix>/<game>/events/<YYYY>/<MM>/<DD>-<part>.ndjson.gz     at most PART_EVENTS events a part, in rid order
//   <prefix>/<game>/installs/<YYYY>/<MM>/<DD>-<part>.ndjson.gz   the installs first seen that day, by install id
// Together the installs files are the install log, one day at a time (a whole copy every day would read every install
// of every game daily). The bucket is R2 through the optional EXPORTS binding, or any S3-compatible store (src/s3.ts)
// with the key in the Worker secrets EXPORT_S3_KEY_ID and EXPORT_S3_SECRET, never in D1.
//
// A run reads at most RUN_PAGES pages (one D1 query each, src/export.ts) within TIME_MS. A part is the events of one
// or more pages read in one run, gzipped in memory and written once, whole: a part never spans runs, so no partial
// bytes are kept anywhere. Where a run stops it saves its cursor in settings (export:<game>:<day> = the phase, the
// last rid or install id read, the next part's number), and the walker (perGame) brings the next run back to the same
// game until the day is done. The day's last rid is fixed when it starts, so pages stop there rather than reading the
// days after it. A failed upload leaves the cursor at the last part written: the next run writes the same part number
// from the same place, so parts never overlap. A day that failed keeps its cursor, and a game's run finishes its oldest
// unfinished day before the day after (up to RETRY_DAYS back; yesterday waits behind it with a cursor of "null"). A
// cursor older than that is given up, and the last-run record says so (the admin's download covers the day). A
// finished day removes its cursor.
// ponytail: Workers Free allows 10 ms of CPU per invocation, which gzipping a page of 10,000 events can exceed: a
// bucket export beyond small games needs Workers Paid. Events that arrive for a day after its export ran stay out.

import { projectQuery } from "../db.ts";
import { eventPage, installPage, toNdjson } from "../export.ts";
import { MAX_PAGE } from "../export-files.ts";
import { S3Error, s3Delete, s3Fix, s3Put } from "../s3.ts";

// A setting, read here rather than with src/jobs.ts's getSetting: that module imports this one for its registry.
async function getSetting(db: D1Database, key: string): Promise<string | null> {
	const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
	return row?.value ?? null;
}

/** The bindings, with what wrangler.jsonc doesn't declare: the R2 binding it ships commented out (so `wrangler types`
 *  leaves it out of Env), and the S3 key's two secrets. Each present only where it was added. */
export type ExportEnv = Env & {
	EXPORTS?: Pick<R2Bucket, "put" | "delete">;
	EXPORT_S3_KEY_ID?: string;
	EXPORT_S3_SECRET?: string;
};

export const EXPORT_TARGETS = ["off", "r2", "s3"] as const;
export type ExportSettings = {
	target: (typeof EXPORT_TARGETS)[number];
	/** The S3 target's https origin, bucket and region; null for R2 or until set. */
	endpoint: string | null;
	bucket: string | null;
	region: string | null;
	/** Where in the bucket the files go: '' for its root, never with a leading or trailing slash. */
	prefix: string;
	/** "*" for every game, or the ids of the games exported. */
	games: "*" | string[];
};
/** What the last run did: the day it exported, the files every game's runs have written for that day so far, and an
 *  error with a fix, naming the game it is about (game; otherwise the last game run). */
export type ExportRun = {
	at: number;
	day: string;
	game: string;
	files: number;
	error: string | null;
	fix: string | null;
};

/** The settings keys: the settings themselves, and the last run's record. A day's cursor is export:<game>:<day>. */
export const EXPORT_SETTING = "export";
export const EXPORT_LAST = "export:last";
const EXPORT_OFF: ExportSettings = {
	target: "off",
	endpoint: null,
	bucket: null,
	region: null,
	prefix: "",
	games: "*",
};
/** The UTC hour the export's day starts. */
export const EXPORT_AT = 2;
/** The most events (or installs) one file holds: its NDJSON is buffered in memory, well under the Worker's 128 MB. */
const PART_EVENTS = 50_000;
/** The most pages one run reads, and so the most files it writes (a file takes a page at least). */
export const RUN_PAGES = 10;
const TIME_MS = 10_000;
/** How many days back a day whose export didn't finish is tried again; an older one is given up. */
const RETRY_DAYS = 7;
/** D1 queries a game's run spends: the batch that finds its oldest unfinished day, exportDay's cursor read, the day's
 *  first and last rid, RUN_PAGES pages and the cursor's write; the last-run record; the walker's write that keeps it
 *  on the game. */
export const WORK_BUDGET = 1 + 1 + 1 + RUN_PAGES + 1 + 1 + 1;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The export settings as saved; off when never set. */
export async function readExport(db: D1Database): Promise<ExportSettings> {
	const raw = await getSetting(db, EXPORT_SETTING);
	return raw ? { ...EXPORT_OFF, ...(JSON.parse(raw) as Partial<ExportSettings>) } : EXPORT_OFF;
}

/** The last run's record, or null before the first. */
export async function lastExport(db: D1Database): Promise<ExportRun | null> {
	const raw = await getSetting(db, EXPORT_LAST);
	return raw ? (JSON.parse(raw) as ExportRun) : null;
}

type Cursor =
	| { phase: "events"; after: number; last: number; part: number }
	| { phase: "installs"; after: string; part: number };

/** Page and part sizes and the pages a run reads; tests make them small. */
export type Sizes = { pages?: number; page?: number; part?: number };

const partKey = (game: string, kind: Cursor["phase"], day: string, part: number) =>
	`${game}/${kind}/${day.slice(0, 4)}/${day.slice(5, 7)}/${day.slice(8, 10)}-${String(part).padStart(4, "0")}.ndjson.gz`;

async function gzip(text: string): Promise<Uint8Array<ArrayBuffer>> {
	const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Where a day starts: after the rid before its first event, up to its last; straight to the installs when it has none.
async function start(db: D1Database, projectId: string, day: string): Promise<Cursor> {
	const [range] = await projectQuery<{ first: number | null; last: number | null }>(
		db,
		projectId,
		"SELECT MIN(rid) AS first, MAX(rid) AS last FROM ev WHERE day = :day",
		{ day },
	);
	return range?.first == null || range.last == null
		? { phase: "installs", after: "", part: 1 }
		: { phase: "events", after: range.first - 1, last: range.last, part: 1 };
}

/** Writes what is left of one game's day through `put`, within budgetMs and the sizes' pages, from the cursor in
 *  settings. done: the day is written (its cursor removed). parts: the files this run wrote. Throws what put throws,
 *  after saving the cursor at the last file written. */
export async function exportDay(
	env: Env,
	projectId: string,
	day: string,
	put: (key: string, body: Uint8Array<ArrayBuffer>) => Promise<void>,
	budgetMs: number,
	sizes: Sizes = {},
): Promise<{ done: boolean; parts: number }> {
	const started = Date.now();
	const { pages = RUN_PAGES, part = PART_EVENTS } = sizes;
	// A part holds a page at least, so each turn of the loop below reads one.
	const page = Math.min(sizes.page ?? MAX_PAGE, part);
	const timeLeft = () => Date.now() - started < budgetMs;
	const key = `export:${projectId}:${day}`;
	const saved = await getSetting(env.DB, key);
	// A day queued behind an older one that failed holds "null" until it starts.
	const resumed = saved === null ? null : (JSON.parse(saved) as Cursor | null);
	if (resumed === null && !timeLeft()) return { done: false, parts: 0 };
	let committed: Cursor | "done" = resumed ?? (await start(env.DB, projectId, day));
	let read = 0;
	let parts = 0;
	try {
		while (committed !== "done" && read < pages && timeLeft()) {
			let next: Cursor = committed;
			let text = "";
			let n = 0;
			let over = false;
			while (!over && read < pages && timeLeft() && n + page <= part) {
				read++;
				if (next.phase === "events") {
					const { after, last } = next;
					const p = await eventPage(env.DB, projectId, { from: day, to: day, after: { after, last }, limit: page });
					text += toNdjson(p.events);
					n += p.events.length;
					if (p.next === null) over = true;
					else next = { ...next, after: p.next.after };
				} else {
					const p = await installPage(env.DB, projectId, { after: next.after, limit: page, day });
					text += p.installs.map((i) => `${JSON.stringify(i)}\n`).join("");
					n += p.installs.length;
					if (p.next === null) over = true;
					else next = { ...next, after: p.next };
				}
			}
			if (n > 0) {
				await put(partKey(projectId, next.phase, day, next.part), await gzip(text));
				parts++;
				next = { ...next, part: next.part + 1 };
			}
			committed = !over ? next : next.phase === "events" ? { phase: "installs", after: "", part: 1 } : "done";
		}
	} finally {
		const value = committed === "done" ? null : JSON.stringify(committed);
		// One statement: the game's older cursors go (a failed day's), and this one is saved or, once done, removed.
		if (value !== saved)
			await env.DB.batch([
				env.DB.prepare(`DELETE FROM settings WHERE key > ?1 AND key ${value === null ? "<=" : "<"} ?2`).bind(
					`export:${projectId}:`,
					key,
				),
				...(value === null
					? []
					: [
							env.DB.prepare(
								"INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
							).bind(key, value),
						]),
			]);
	}
	return { done: committed === "done", parts };
}

/** A setting the bucket needs is missing: what to do, for Settings and the last-run record. */
class ExportProblem extends Error {
	override name = "ExportProblem";
	readonly fix: string;
	constructor(message: string, fix: string) {
		super(message);
		this.fix = fix;
	}
}

export const R2_FIX = [
	"To export to R2 through a binding:",
	"1. Create the bucket: pnpm exec wrangler r2 bucket create maywind-exports",
	'2. Uncomment the "r2_buckets" block in wrangler.jsonc (the EXPORTS binding), and under env.hosted too if you use it.',
	"3. Deploy again: pnpm run deploy.",
	"Or choose S3-compatible with R2's S3 API: endpoint https://<account id>.r2.cloudflarestorage.com, region auto.",
].join("\n");
export const SECRETS_FIX = [
	"Set the bucket's access key as two Worker secrets (they are never stored in settings):",
	"  pnpm exec wrangler secret put EXPORT_S3_KEY_ID",
	"  pnpm exec wrangler secret put EXPORT_S3_SECRET",
	"On celld, set both in the environment of pnpm run deploy:celld instead.",
].join("\n");

/** The bucket the settings name, with the prefix applied to every key. Throws an ExportProblem when the binding or
 *  the secrets it needs are missing. */
export function exportBucket(env: ExportEnv, s: ExportSettings) {
	const full = (key: string) => (s.prefix ? `${s.prefix}/${key}` : key);
	if (s.target === "r2") {
		const r2 = env.EXPORTS;
		if (!r2) throw new ExportProblem("This deployment has no EXPORTS (R2) binding.", R2_FIX);
		return {
			put: async (key: string, body: Uint8Array<ArrayBuffer>, type = "application/gzip") => {
				await r2.put(full(key), body, { httpMetadata: { contentType: type } });
			},
			delete: (key: string) => r2.delete(full(key)),
		};
	}
	if (s.target !== "s3" || !s.endpoint || !s.bucket || !s.region)
		throw new ExportProblem("Export is off.", "Choose R2 or an S3-compatible bucket in Settings.");
	if (!env.EXPORT_S3_KEY_ID || !env.EXPORT_S3_SECRET)
		throw new ExportProblem("The S3 key isn't set: EXPORT_S3_KEY_ID and EXPORT_S3_SECRET.", SECRETS_FIX);
	const t = {
		endpoint: s.endpoint,
		bucket: s.bucket,
		region: s.region,
		keyId: env.EXPORT_S3_KEY_ID,
		secret: env.EXPORT_S3_SECRET,
	};
	return {
		put: (key: string, body: Uint8Array<ArrayBuffer>, type = "application/gzip") => s3Put(t, full(key), body, type),
		delete: (key: string) => s3Delete(t, full(key)),
	};
}

/** What to do about an export error, where it is known. */
export function exportFix(error: unknown): string | null {
	if (error instanceof ExportProblem) return error.fix;
	if (error instanceof S3Error) return s3Fix(error.code);
	return null;
}

/** The day a run at `now` exports: the day before the one its 02:00 UTC period started on. */
export const exportDayOf = (now: number) =>
	new Date(Math.floor((now - EXPORT_AT * HOUR) / DAY) * DAY - DAY).toISOString().slice(0, 10);

/** Once per export day (export:queued names it), queues `yesterday` for every selected game as a cursor of "null", so
 *  a game the walk doesn't reach that day keeps its day, and a game's remaining work is exactly its cursors. One batch,
 *  whichever run it is. */
export async function queueDay(db: D1Database, s: ExportSettings, yesterday: string): Promise<void> {
	await db.batch([
		db
			.prepare(
				`INSERT INTO settings (key, value)
				SELECT 'export:' || id || ':' || ?1, 'null' FROM projects
				WHERE (?2 = '"*"' OR id IN (SELECT value FROM json_each(?2)))
					AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'export:queued' AND value = ?1)
				ON CONFLICT (key) DO NOTHING`,
			)
			.bind(yesterday, JSON.stringify(s.games)),
		db
			.prepare(
				"INSERT INTO settings (key, value) VALUES ('export:queued', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
			)
			.bind(yesterday),
	]);
}

// The last-run record, in one statement. The files add up over every game's runs for the same day. An error names its
// game, and stays while other games' runs of that day go well: only that game's next good run (or a new day) clears it.
const KEEP_ERROR = `(?6 IS NULL AND json_extract(value, '$.day') = ?3 AND json_extract(value, '$.error') IS NOT NULL
	AND json_extract(value, '$.game') <> ?4)`;
async function record(db: D1Database, run: ExportRun) {
	const kept = (field: string, given: string) =>
		`CASE WHEN ${KEEP_ERROR} THEN json_extract(value, '$.${field}') ELSE ${given} END`;
	await db
		.prepare(
			`INSERT INTO settings (key, value) VALUES (?1, json_object('at', ?2, 'day', ?3, 'game', ?4, 'files', ?5, 'error', ?6, 'fix', ?7))
			ON CONFLICT (key) DO UPDATE SET value = json_object('at', ?2, 'day', ?3, 'game', ${kept("game", "?4")},
				'files', CASE WHEN json_extract(value, '$.day') = ?3 THEN json_extract(value, '$.files') + ?5 ELSE ?5 END,
				'error', ${kept("error", "?6")}, 'fix', ${kept("fix", "?7")})`,
		)
		.bind(EXPORT_LAST, run.at, run.day, run.game, run.files, run.error, run.fix)
		.run();
}

// The day a game's run exports: its oldest unfinished day (one with a cursor) within RETRY_DAYS before `yesterday`, or
// yesterday. One batch: the cursors of days older than that are removed (given up, and returned to be said so), and
// when an older day is to be finished first, yesterday is queued behind it (a cursor of "null"), so a day that fails
// again and again never leaves the days after it unexported.
async function dayToExport(
	db: D1Database,
	game: string,
	yesterday: string,
): Promise<{ day: string; givenUp: string[] }> {
	const prefix = `export:${game}:`;
	const oldest = `${prefix}${new Date(Date.parse(yesterday) - RETRY_DAYS * DAY).toISOString().slice(0, 10)}`;
	const last = `${prefix}${yesterday}`;
	const [gone, , left] = await db.batch<{ key: string }>([
		db.prepare("DELETE FROM settings WHERE key > ?1 AND key < ?2 RETURNING key").bind(prefix, oldest),
		db
			.prepare(
				"INSERT INTO settings (key, value) SELECT ?1, 'null' WHERE EXISTS (SELECT 1 FROM settings WHERE key >= ?2 AND key < ?1) ON CONFLICT (key) DO NOTHING",
			)
			.bind(last, oldest),
		db.prepare("SELECT key FROM settings WHERE key >= ?1 AND key < ?2 ORDER BY key LIMIT 1").bind(oldest, last),
	]);
	const dayOf = (key: string) => key.slice(prefix.length);
	return {
		day: left.results[0] ? dayOf(left.results[0].key) : yesterday,
		givenUp: gone.results.map((r) => dayOf(r.key)),
	};
}

/** One game's turn of the export job: its oldest day whose export didn't finish (up to RETRY_DAYS back), then
 *  yesterday, as many files as a run may write. `more` while a day is left. An error is recorded with its fix, then
 *  thrown for the walker to record; so are the days given up for being too old. */
export async function exportGame(
	env: ExportEnv,
	s: ExportSettings,
	game: string,
	now: number,
	sizes: Sizes = {},
): Promise<string | { outcome: string; more: true }> {
	if (s.games !== "*" && !s.games.includes(game)) return "not selected";
	const yesterday = exportDayOf(now);
	let day = yesterday;
	let givenUp: string[] = [];
	let files = 0;
	const gaveUp = () =>
		givenUp.length ? `Gave up on ${givenUp.join(", ")} after ${RETRY_DAYS} days of trying again.` : null;
	try {
		({ day, givenUp } = await dayToExport(env.DB, game, yesterday));
		// The bucket is checked when there is a file to write, so a day that can't be written keeps its cursor.
		let bucket: ReturnType<typeof exportBucket> | null = null;
		const put = async (key: string, body: Uint8Array<ArrayBuffer>) => {
			bucket ??= exportBucket(env, s);
			await bucket.put(key, body);
			files++;
		};
		const { done } = await exportDay(env, game, day, put, TIME_MS, sizes);
		const error = gaveUp();
		await record(env.DB, { at: now, day, game, files, error, fix: error && GAVE_UP_FIX });
		const outcome = `${day}: ${files} files written${done ? ", the day is done" : ""}`;
		return done && day === yesterday ? outcome : { outcome, more: true };
	} catch (error) {
		const message = [error instanceof Error ? error.message : String(error), gaveUp()].filter(Boolean).join(" ");
		await record(env.DB, { at: now, day, game, files, error: message, fix: exportFix(error) });
		throw error;
	}
}

const GAVE_UP_FIX = "Download the days given up from the game's Data page: it reads any range of days.";
