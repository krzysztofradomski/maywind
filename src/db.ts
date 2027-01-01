// The game store (a game is a "project" in table and function names): the one module that names the per-project tables.
//   projectQuery   reads one project's rows         append        writes events for one project
//   eraseProject   removes a project everywhere     setUpGame     creates one
//   eraseInstall   removes one install of a project pruneEvents   deletes a project's events past its retention
//
// Reading. Each query sees pre-filtered views of ONE project:
//   ev      = its events, each with its rid (the row's id, which grows as events are written: src/export.ts pages by it)
//             and its install's source (looked up in install_log, one row per event, only by a query that names it)
//   inst    = its installs (first-seen day, platform, runtime, version, country, source)
//   asg     = its A/B assignments project = its row     health  = its integration health (day, reason, n, sample)
//   mem     = which saved segments each install is in (refreshed daily)
// and may not name the real tables, so a query cannot read another tenant's rows even if it forgets a WHERE.
// Values go in by name: write :since in the SQL and pass { since }. The store numbers the slots itself, so no query
// counts them and two helpers can't claim the same one. A name with no value is an error; a value nobody names is ignored.

import { hex } from "./bytes.ts";
import { deleteMaps } from "./sourcemaps.ts";

const SCOPE = [
	"ev AS (SELECT rowid AS rid, *, (SELECT source FROM install_log AS i WHERE i.project_id = ?1 AND i.install_id = events.install_id) AS source FROM events WHERE project_id = ?1)",
	"inst AS (SELECT * FROM install_log WHERE project_id = ?1)",
	"asg AS (SELECT * FROM assignments WHERE project_id = ?1)",
	"project AS (SELECT * FROM projects WHERE id = ?1)",
	"health AS (SELECT * FROM ingest_health WHERE project_id = ?1)",
	"mem AS (SELECT * FROM segment_members WHERE project_id = ?1)",
].join(", ");
// Every table keyed by project_id. The read guard and eraseProject both come from this list: add a new table here.
// Deployment-wide tables users, invites, api_tokens, audit, dashboard_templates, job_runs, settings, channels, status_days, status_notes, fx_rates and ai_usage are
// refused by the read guard but not erased with a game. Alerts and reports belong to a game: erased with it, kept by a
// reset. A portfolio report (project_id NULL) is deployment-wide: no game's erasure touches it.
const PROJECT_TABLES = [
	"events",
	"install_log",
	"assignments",
	"experiments",
	"configs",
	"dashboards",
	"ingest_health",
	"segments",
	"funnels",
	"error_groups",
	"shares",
	"segment_members",
	"alerts",
	"reports",
] as const;
// What a reset keeps: the game's own arrangements (dashboards, saved segments and funnels, the links that share a
// dashboard, its alerts and reports). Everything recorded, and everything derived from it (error groups, segment membership), goes.
const KEPT_ON_RESET: readonly string[] = ["dashboards", "segments", "funnels", "shares", "alerts", "reports"];
const FORBIDDEN = new RegExp(
	`\\b(${PROJECT_TABLES.join("|")}|projects|users|invites|api_tokens|audit|dashboard_templates|job_runs|settings|channels|status_days|status_notes|fx_rates|ai_usage|sqlite_\\w*|attach|pragma)\\b|;`,
	"i",
);

// A query over one project's views: the guard, then its :names numbered as slots after ?1 (the project).
function scoped(projectId: string, sql: string, values: Record<string, unknown>) {
	if (!projectId) throw new Error("projectQuery: projectId is required");
	if (FORBIDDEN.test(sql))
		throw new Error("projectQuery: use the ev, inst, asg, project, health and mem views, not tables");
	if (sql.includes("?")) throw new Error("projectQuery: pass values by name (:name), not as ? slots");
	const names: string[] = [];
	// String literals and -- comments are matched first and passed through, so a colon inside them stays text.
	const body = sql.trim().replace(/'(?:[^']|'')*'|--[^\n]*|:([a-z_][a-z0-9_]*)/gi, (text, name?: string) => {
		if (name === undefined) return text;
		if (!Object.hasOwn(values, name)) throw new Error(`projectQuery: no value for :${name}`);
		if (!names.includes(name)) names.push(name);
		return `?${names.indexOf(name) + 2}`; // ?1 is the project
	});
	return { body, binds: [projectId, ...names.map((n) => values[n] ?? null)] };
}

// The statement for one read over one project's views.
function viewQuery(db: D1Database, projectId: string, sql: string, values: Record<string, unknown>) {
	const { body, binds } = scoped(projectId, sql, values);
	const full = /^with\s/i.test(body) ? `WITH ${SCOPE}, ${body.slice(5)}` : `WITH ${SCOPE} ${body}`;
	return db.prepare(full).bind(...binds);
}

export async function projectQuery<T = Record<string, unknown>>(
	db: D1Database,
	projectId: string,
	sql: string,
	values: Record<string, unknown> = {},
): Promise<T[]> {
	const { results } = await viewQuery(db, projectId, sql, values).all<T>();
	return results;
}

/** Several reads over one project's views, each as projectQuery runs it, in one D1 batch: one query of the 50 a Worker
 *  invocation may run on Workers Free, however many it holds. The rows of each, in order. */
export async function projectQueries<T = Record<string, unknown>>(
	db: D1Database,
	projectId: string,
	reads: { sql: string; values: Record<string, unknown> }[],
): Promise<T[][]> {
	if (!reads.length) return [];
	const done = await db.batch<T>(reads.map((r) => viewQuery(db, projectId, r.sql, r.values)));
	return done.map((r) => r.results);
}

/** The database with its reads gathered into batches: every `all()` and `first()` started before the event loop next
 *  turns (the runners a Promise.all starts together, say) goes to D1 as one batch, so a wave of reads is one of the 50
 *  queries a Worker invocation may run on Workers Free, however many statements it holds. A batch that fails fails
 *  every read in it. For reads only: `run()` and `raw()` go to D1 on their own, as they would without it. */
export function batchedReads(db: D1Database): D1Database {
	let queue: { statement: D1PreparedStatement; done: (r: D1Result) => void; failed: (e: unknown) => void }[] = [];
	const unwrapped = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
	const flush = async () => {
		const taken = queue;
		queue = [];
		try {
			const results = await db.batch(taken.map((t) => t.statement));
			for (const [i, t] of taken.entries()) t.done(results[i]);
		} catch (error) {
			for (const t of taken) t.failed(error);
		}
	};
	const read = (statement: D1PreparedStatement) =>
		new Promise<D1Result>((done, failed) => {
			if (!queue.length) setTimeout(flush, 0);
			queue.push({ statement, done, failed });
		});
	const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
		const wrapped = new Proxy(statement, {
			get(target, key) {
				if (key === "bind") return (...values: unknown[]) => wrap(target.bind(...values));
				if (key === "all") return () => read(target);
				if (key === "first")
					return (column?: string) =>
						column === undefined ? read(target).then((r) => r.results[0] ?? null) : target.first(column);
				const value: unknown = Reflect.get(target, key);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		unwrapped.set(wrapped, statement);
		return wrapped;
	};
	return new Proxy(db, {
		get(target, key) {
			if (key === "prepare") return (sql: string) => wrap(target.prepare(sql));
			// A batch of its own (projectQueries) joins the wave.
			if (key === "batch")
				return (statements: D1PreparedStatement[]) => Promise.all(statements.map((s) => read(unwrapped.get(s) ?? s)));
			const value: unknown = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

// --- segment membership: which saved segments each recently active install is in, read on GET /v1/c through mem

/** Removes one segment's members: batched with the segment's own delete, so a deleted segment matches nobody at once. */
export const forgetMembers = (db: D1Database, projectId: string, segment: string) =>
	db.prepare("DELETE FROM segment_members WHERE project_id = ? AND segment = ?").bind(projectId, segment);

/** Replaces the game's whole membership: each segment gets the installs its `select` picks (a SELECT of install_id
 *  over the views, values by name, as projectQuery takes them), and every other segment's rows go. It is one batch,
 *  so one transaction and one of D1's queries per invocation: a reader sees the old rows or the new, never none.
 *  Each segment is written by one INSERT … SELECT, so its values are bound once however many installs match.
 *  Returns the rows written. */
export async function replaceMembers(
	db: D1Database,
	projectId: string,
	picks: { segment: string; select: string; values: Record<string, unknown> }[],
): Promise<number> {
	const others = db
		.prepare("DELETE FROM segment_members WHERE project_id = ? AND segment NOT IN (SELECT value FROM json_each(?))")
		.bind(projectId, JSON.stringify(picks.map((p) => p.segment)));
	const writes = picks.flatMap((p) => {
		const { body, binds } = scoped(projectId, p.select, p.values);
		// The segment's id takes the slot after the select's own values.
		const insert = `WITH ${SCOPE} INSERT INTO segment_members (project_id, segment, install_id)
			SELECT ?1, ?${binds.length + 1}, install_id FROM (${body})`;
		return [forgetMembers(db, projectId, p.segment), db.prepare(insert).bind(...binds, p.segment)];
	});
	const done = await db.batch([others, ...writes]);
	// Every second write is an insert.
	return done.slice(1).reduce((n, r, i) => n + (i % 2 ? r.meta.changes : 0), 0);
}

export type Project = {
	id: string;
	name: string;
	public_key: string | null;
	/** The key before this one, which works until it is turned off (retireKey). */
	previous_key: string | null;
	created_at: number;
	/** How many days of events the game keeps (RETENTION_DAYS); null keeps them until the game is deleted. */
	retention_days: number | null;
};
const PROJECT_COLUMNS = "id, name, public_key, previous_key, created_at, retention_days";

// Every project, on purpose: callers keep only the games their principal sees (seesGame) before showing any.
export async function listProjects(db: D1Database) {
	const { results } = await db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects ORDER BY created_at`).all<Project>();
	return results;
}

/** The next two game ids, in id order, after the one the setting `key` names for `period` (it holds
 *  `<period>:<game id>`); from the first game when it is unset or names another period. One query, for a job that
 *  visits one game per run (src/jobs.ts): the second id says whether another game is left. `after` is the game the
 *  setting names ('' for none), so a job can stay on the next one by putting it back. */
export async function gamesAfter(
	db: D1Database,
	key: string,
	period: string,
): Promise<{ games: string[]; after: string }> {
	const { results } = await db
		.prepare(
			`WITH at AS (SELECT COALESCE((SELECT substr(value, length(?2) + 2) FROM settings
				WHERE key = ?1 AND substr(value, 1, length(?2) + 1) = ?2 || ':'), '') AS id)
			SELECT at.id AS after, p.id FROM at
			LEFT JOIN (SELECT id FROM projects WHERE id > (SELECT id FROM at) ORDER BY id LIMIT 2) AS p ON 1 ORDER BY p.id`,
		)
		.bind(key, period)
		.all<{ after: string; id: string | null }>();
	return {
		games: results.flatMap((r) => (r.id === null ? [] : [r.id])),
		after: results[0]?.after ?? "",
	};
}

/** The next two game ids in id order after the one cursor `key` names for `period`, among the games that still have
 *  an export cursor (export:<id>:<day>) up to `yesterday`: one query, so a game whose days are done costs no run. */
export async function exportGamesAfter(
	db: D1Database,
	key: string,
	period: string,
	yesterday: string,
): Promise<string[]> {
	const { results } = await db
		.prepare(
			`SELECT id FROM projects
			WHERE id > COALESCE((SELECT substr(value, length(?2) + 2) FROM settings
				WHERE key = ?1 AND substr(value, 1, length(?2) + 1) = ?2 || ':'), '')
				AND EXISTS (SELECT 1 FROM settings
					WHERE key > 'export:' || projects.id || ':' AND key <= 'export:' || projects.id || ':' || ?3)
			ORDER BY id LIMIT 2`,
		)
		.bind(key, period, yesterday)
		.all<{ id: string }>();
	return results.map((r) => r.id);
}

export const getProject = (db: D1Database, id: string) =>
	db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ?`).bind(id).first<Project>();

/** Renames a game and sets its retention period, each only when given (undefined leaves it as it is). */
export const updateProject = (
	db: D1Database,
	id: string,
	{ name, retention }: { name?: string; retention?: number | null },
) =>
	db
		.prepare(
			"UPDATE projects SET name = CASE WHEN ?2 THEN ?3 ELSE name END, retention_days = CASE WHEN ?4 THEN ?5 ELSE retention_days END WHERE id = ?1",
		)
		.bind(id, name === undefined ? 0 : 1, name ?? null, retention === undefined ? 0 : 1, retention ?? null)
		.run();

/** How a game's dashboards are arranged: ids in their order, and the ids the sidebar leaves out. A dashboard neither
 *  names comes after, in the usual order; an id that is gone is passed over. */
export type Arrangement = { order: string[]; hidden: string[] };

export async function readArrangement(db: D1Database, id: string): Promise<Arrangement> {
	const row = await db
		.prepare("SELECT dashboards_arranged AS saved FROM projects WHERE id = ?")
		.bind(id)
		.first<{ saved: string | null }>();
	return row?.saved ? (JSON.parse(row.saved) as Arrangement) : { order: [], hidden: [] };
}

export const writeArrangement = (db: D1Database, id: string, a: Arrangement) =>
	db
		.prepare("UPDATE projects SET dashboards_arranged = ? WHERE id = ?")
		.bind(a.order.length || a.hidden.length ? JSON.stringify(a) : null, id)
		.run();

// --- a game's retention period, and erasing one install

/** The retention periods a game may choose, in days. */
export const RETENTION_DAYS = { min: 7, max: 3650 } as const;
/** Rows one delete takes at most: each one statement, like the housekeeping job's (src/jobs/prune.ts). */
export const DELETE_CHUNK = 5000;

/** The games with a retention period that still have events before their cut-off, with that cut-off (the first day
 *  kept: `today` less the period). One read for the housekeeping job: the projects table, which holds a row per game,
 *  and for each game with a period one seek into events_by_day; a game whose old days are gone is left out, so a run
 *  never spends a query on it. */
export async function retentionCuts(db: D1Database, today: string): Promise<{ id: string; before: string }[]> {
	const { results } = await db
		.prepare(
			`SELECT id, before FROM (SELECT id, date(?1, '-' || retention_days || ' days') AS before FROM projects
				WHERE retention_days IS NOT NULL) AS p
			WHERE EXISTS (SELECT 1 FROM events WHERE project_id = p.id AND day < p.before) ORDER BY id`,
		)
		.bind(today)
		.all<{ id: string; before: string }>();
	return results;
}

/** Deletes up to `limit` of a game's events from days before `beforeDay` (YYYY-MM-DD), found by events_by_day; the
 *  number deleted. A full chunk means more may be left. Installs, assignments and segment membership stay: retention
 *  is about what happened, and the install's first-seen row is what keeps new installs and retention right. */
export async function pruneEvents(db: D1Database, projectId: string, beforeDay: string, limit = DELETE_CHUNK) {
	const { meta } = await db
		.prepare("DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE project_id = ? AND day < ? LIMIT ?)")
		.bind(projectId, beforeDay, limit)
		.run();
	return meta.changes;
}

/** Every table that holds an install's rows (an install_id column): an erasure deletes from each. */
const INSTALL_TABLES = ["install_log", "assignments", "segment_members"] as const;
/** Batches one erasure runs at most: a few of D1's 50 queries per invocation on Workers Free are the request's own. */
const ERASE_ROUNDS = 20;

/** Erases one install of one game: its events, its first-seen row, its A/B assignments and its segment membership.
 *  Each round is one D1 batch (one transaction): a chunk of DELETE_CHUNK events, found by events_by_install, and the
 *  install's other rows, which the first round already empties. An install with more events than `rounds` chunks
 *  says `more`, and the caller asks again. A later batch from the same install is stored as a new install. */
export async function eraseInstall(
	db: D1Database,
	projectId: string,
	installId: string,
	{ chunk = DELETE_CHUNK, rounds = ERASE_ROUNDS }: { chunk?: number; rounds?: number } = {},
): Promise<{ events: number; rows: number; more: boolean }> {
	if (!projectId || !installId) throw new Error("eraseInstall: projectId and installId are required");
	let events = 0,
		rows = 0,
		more = true;
	for (let round = 0; round < rounds && more; round++) {
		const done = await db.batch([
			db
				.prepare(
					"DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE project_id = ? AND install_id = ? LIMIT ?)",
				)
				.bind(projectId, installId, chunk),
			...INSTALL_TABLES.map((t) =>
				db.prepare(`DELETE FROM ${t} WHERE project_id = ? AND install_id = ?`).bind(projectId, installId),
			),
		]);
		const taken = done[0].meta.changes;
		events += taken;
		rows += done.reduce((n, r) => n + r.meta.changes, 0);
		more = taken >= chunk;
	}
	// Out of rounds after a full chunk: whether one is left, so that `more` is never a call that finds nothing.
	if (more)
		more = !!(await db
			.prepare("SELECT 1 AS left FROM events WHERE project_id = ? AND install_id = ? LIMIT 1")
			.bind(projectId, installId)
			.first());
	return { events, rows, more };
}

// Where a project's live config sits in KV (written by config.ts, read by the event endpoint).
export const liveConfigKey = (projectId: string) => `cfg:${projectId}`;

// Removes a project and everything stored for it, in D1 and KV. Its key stops working within minutes (the edge caches
// key lookups), and append writes nothing for it from the moment it is gone.
// `reset` empties it instead: what was recorded and tuned goes; the game, its key and what KEPT_ON_RESET names stay.
export async function eraseProject(db: D1Database, keys: KVNamespace, id: string, { reset = false } = {}) {
	const row = await getProject(db, id);
	await db.batch([
		...PROJECT_TABLES.filter((t) => !(reset && KEPT_ON_RESET.includes(t))).map((t) =>
			db.prepare(`DELETE FROM ${t} WHERE project_id = ?`).bind(id),
		),
		...(reset ? [] : [db.prepare("DELETE FROM projects WHERE id = ?").bind(id)]),
		// Its export cursors (export:<id>:<day>) go too, so the export walk doesn't visit it for what is gone.
		db.prepare("DELETE FROM settings WHERE key > 'export:' || ?1 || ':' AND key < 'export:' || ?1 || ';'").bind(id),
	]);
	if (!reset) for (const key of [row?.public_key, row?.previous_key]) if (key) await keys.delete(key);
	await keys.delete(liveConfigKey(id));
	if (!reset) await deleteMaps(keys, id);
}

// --- writing

export type EventRow = {
	install_id: string;
	session_id: string;
	platform: string;
	runtime: string;
	version: string;
	type: string;
	name: string | null;
	status: string | null;
	value: number | null;
	item: string | null;
	currency: string | null;
	fields: string | null;
	detail: string | null;
	fp: string | null;
	/** The event's number within its session: a row with one is stored once per install and session, however often it is sent. */
	n?: number | null;
	country: string | null;
	/** Where the install came from on its first visit: kept with the install, not the event. */
	source?: string | null;
	ts: number;
	day: string;
};
/** One line of integration health: a batch's outcome (a refusal's reason, "ok" or "sdk:<id>") with a sample to show. */
export type Health = { reason: string; sample?: string | null };
export type Assignment = { experiment: string; install_id: string; variant: string; day: string };

type Value = string | number | null;
const lit = (v: Value) => {
	if (v === null) return "NULL";
	if (typeof v === "string") return `'${v.replaceAll("'", "''")}'`;
	if (!Number.isFinite(v)) throw new Error("append: numbers must be finite");
	return String(v);
};

// Multi-row INSERTs. Bound: as many rows as fit in D1's 100 parameters per statement. Inline: 400 rows per statement,
// values written into the SQL text. Every row starts with its project id (column1), and rows for a project that does
// not exist are not written: a key can stay cached at the edge for minutes after its game is erased, and events that
// arrive in that time must not outlive the game.
function inserts(db: D1Database, into: string, tail: string, rows: Value[][], inline: boolean): D1PreparedStatement[] {
	if (!rows.length) return [];
	const per = inline ? 400 : Math.floor(100 / rows[0].length);
	const out: D1PreparedStatement[] = [];
	const sql = (values: string) =>
		`INSERT INTO ${into} SELECT * FROM (VALUES ${values}) WHERE EXISTS (SELECT 1 FROM projects WHERE id = column1) ${tail}`;
	for (let i = 0; i < rows.length; i += per) {
		const chunk = rows.slice(i, i + per);
		out.push(
			inline
				? db.prepare(sql(chunk.map((r) => `(${r.map(lit).join(",")})`).join(",")))
				: db.prepare(sql(chunk.map((r) => `(${r.map(() => "?").join(",")})`).join(","))).bind(...chunk.flat()),
		);
	}
	return out;
}

// How the batches a game sends fared today, counted by reason. The first sample of the day is kept, cut short, so the
// Setup page can show what was wrong without a row per refused batch.
const SAMPLE_CHARS = 500;
/** Today as "2026-12-03" (UTC). */
export const today = () => new Date().toISOString().slice(0, 10);
function healthRow(db: D1Database, projectId: string, { reason, sample }: Health) {
	return db
		.prepare(
			"INSERT INTO ingest_health (project_id, day, reason, n, sample) SELECT ?1, ?2, ?3, 1, ?4 WHERE EXISTS (SELECT 1 FROM projects WHERE id = ?1) ON CONFLICT DO UPDATE SET n = n + 1",
		)
		.bind(projectId, today(), reason, sample?.slice(0, SAMPLE_CHARS) ?? null);
}

/** Counts one outcome for a game (a refusal, a rate limit). Accepted batches are counted by append, in its batch. */
export async function recordHealth(db: D1Database, projectId: string, reason: string, sample?: string | null) {
	await healthRow(db, projectId, { reason, sample }).run();
}

// Appends events for one project, in one transaction, and keeps what follows from them in step: each install's first
// day (and the platform, runtime, version and country it started on, and where it came from) and its A/B assignments. A project that does not exist
// gets nothing written. `health` rows (the batch's outcome) go in the same transaction.
// `generated` is for rows this Worker made up itself (the demo game), where thousands must fit in a few statements:
// their values are written into the SQL text. Never set it for anything a client sent: those stay bound parameters.
export async function append(
	db: D1Database,
	projectId: string,
	events: EventRow[],
	assignments: Assignment[] = [],
	{ generated: inline = false, health = [] }: { generated?: boolean; health?: Health[] } = {},
) {
	if (!projectId) throw new Error("append: projectId is required");
	const firsts = new Map<string, EventRow>();
	for (const e of events) {
		const f = firsts.get(e.install_id);
		if (!f || e.ts < f.ts) firsts.set(e.install_id, e);
	}
	// A retried batch repeats its events' (project, install, session, n): the partial unique index skips them. Events without n
	// (older SDKs) are always new. install_log and assignments are idempotent already.
	await db.batch([
		...inserts(
			db,
			"events (project_id, install_id, session_id, platform, runtime, version, type, name, status, value, item, currency, fields, detail, fp, n, country, ts, day)",
			"ON CONFLICT DO NOTHING",
			events.map((e) => [
				projectId,
				e.install_id,
				e.session_id,
				e.platform,
				e.runtime,
				e.version,
				e.type,
				e.name,
				e.status,
				e.value,
				e.item,
				e.currency,
				e.fields,
				e.detail,
				e.fp,
				e.n ?? null,
				e.country,
				e.ts,
				e.day,
			]),
			inline,
		),
		...inserts(
			db,
			"install_log (project_id, install_id, first_day, platform, runtime, version, country, source)",
			"ON CONFLICT DO UPDATE SET first_day = MIN(first_day, excluded.first_day), country = COALESCE(country, excluded.country), source = COALESCE(source, excluded.source)",
			[...firsts.values()].map((e) => [
				projectId,
				e.install_id,
				e.day,
				e.platform,
				e.runtime,
				e.version,
				e.country,
				e.source ?? null,
			]),
			inline,
		),
		...inserts(
			db,
			"assignments (project_id, experiment, install_id, variant, day)",
			"ON CONFLICT DO NOTHING",
			assignments.map((a) => [projectId, a.experiment, a.install_id, a.variant, a.day]),
			inline,
		),
		...health.map((h) => healthRow(db, projectId, h)),
	]);
}

export const randomHex = (bytes: number) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

const newKey = () => `pk_${randomHex(18)}`;

/** Gives a game a new key and keeps the present one working as its previous_key. Null when it still has an old one, or
 *  another request got there first. The new key works before the game names it, so a failure between the two leaves at
 *  most a key nobody was told. */
export async function rotateKey(db: D1Database, keys: KVNamespace, g: Project): Promise<string | null> {
	const key = newKey();
	await keys.put(key, g.id);
	const done = await db
		.prepare(
			"UPDATE projects SET previous_key = public_key, public_key = ?2 WHERE id = ?1 AND public_key IS ?3 AND previous_key IS NULL",
		)
		.bind(g.id, key, g.public_key)
		.run();
	if (done.meta.changes === 1) return key;
	await keys.delete(key);
	return null;
}

/** Turns a game's old key off, within minutes (the edge caches key lookups). The key goes first, so a failure between
 *  the two can be tried again. */
export async function retireKey(db: D1Database, keys: KVNamespace, id: string, previous: string): Promise<void> {
	await keys.delete(previous);
	await db
		.prepare("UPDATE projects SET previous_key = NULL WHERE id = ? AND previous_key = ?")
		.bind(id, previous)
		.run();
}

// Creates a project and its public key. The same setupKey always returns the same project, so retries are safe.
export async function setUpGame(
	db: D1Database,
	keys: KVNamespace,
	name: string,
	setupKey: string,
	fixed?: { id: string; key: string },
	beforeCreate?: () => void,
) {
	const find = () =>
		db
			.prepare("SELECT id, name, public_key FROM projects WHERE setup_key = ?")
			.bind(setupKey)
			.first<{ id: string; name: string; public_key: string }>();
	let row = await find();
	let created = false;
	if (!row) {
		// Check creation permission before any write, while allowing callers to inspect an existing retry.
		beforeCreate?.();
		const id = fixed?.id ?? `p_${randomHex(6)}`,
			key = fixed?.key ?? newKey();
		const res = await db
			.prepare(
				"INSERT INTO projects (id, name, created_at, public_key, setup_key) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
			)
			.bind(id, name, Date.now(), key, setupKey)
			.run();
		created = res.meta.changes === 1;
		row = await find();
		if (!row) throw new Error("setUpGame: project row missing after insert");
	}
	// Written on every call: if an earlier call died between D1 and KV, the retry repairs it.
	await keys.put(row.public_key, row.id);
	return { id: row.id, name: row.name, key: row.public_key, created };
}

/** How many bytes the whole database takes, which D1 says with every answer; null on a host that doesn't (celld). */
export async function databaseBytes(db: D1Database): Promise<number | null> {
	const { meta } = await db.prepare("SELECT 1").all();
	return typeof meta?.size_after === "number" ? meta.size_after : null;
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
