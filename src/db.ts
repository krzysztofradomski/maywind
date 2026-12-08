// The game store (a game is a "project" in table and function names): the one module that names the per-project tables.
//   projectQuery   reads one project's rows         append        writes events for one project
//   eraseProject   removes a project everywhere     setUpGame     creates one
//
// Reading. Each query sees pre-filtered views of ONE project:
//   ev      = its events, each with its rid (the row's id, which grows as events are written: src/export.ts pages by it)
//   inst    = its installs (first-seen day, platform, runtime, version, country)
//   asg     = its A/B assignments project = its row     health  = its integration health (day, reason, n, sample)
//   mem     = which saved segments each install is in (refreshed daily)
// and may not name the real tables, so a query cannot read another tenant's rows even if it forgets a WHERE.
// Values go in by name: write :since in the SQL and pass { since }. The store numbers the slots itself, so no query
// counts them and two helpers can't claim the same one. A name with no value is an error; a value nobody names is ignored.

const SCOPE = [
	"ev AS (SELECT rowid AS rid, * FROM events WHERE project_id = ?1)",
	"inst AS (SELECT * FROM install_log WHERE project_id = ?1)",
	"asg AS (SELECT * FROM assignments WHERE project_id = ?1)",
	"project AS (SELECT * FROM projects WHERE id = ?1)",
	"health AS (SELECT * FROM ingest_health WHERE project_id = ?1)",
	"mem AS (SELECT * FROM segment_members WHERE project_id = ?1)",
].join(", ");
// Every table keyed by project_id. The read guard and eraseProject both come from this list: add a new table here.
// Deployment-wide tables users, invites, api_tokens, audit, dashboard_templates, job_runs, settings, channels, status_days and status_notes are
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
	`\\b(${PROJECT_TABLES.join("|")}|projects|users|invites|api_tokens|audit|dashboard_templates|job_runs|settings|channels|status_days|status_notes|sqlite_\\w*|attach|pragma)\\b|;`,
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

export type Project = { id: string; name: string; public_key: string | null; created_at: number };

// Every project, on purpose: callers keep only the games their principal sees (seesGame) before showing any.
export async function listProjects(db: D1Database) {
	const { results } = await db
		.prepare("SELECT id, name, public_key, created_at FROM projects ORDER BY created_at")
		.all<Project>();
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

export const getProject = (db: D1Database, id: string) =>
	db.prepare("SELECT id, name, public_key, created_at FROM projects WHERE id = ?").bind(id).first<Project>();

export const renameProject = (db: D1Database, id: string, name: string) =>
	db.prepare("UPDATE projects SET name = ? WHERE id = ?").bind(name, id).run();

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
	]);
	if (row?.public_key && !reset) await keys.delete(row.public_key);
	await keys.delete(liveConfigKey(id));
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
// day (and the platform, runtime, version and country it started on) and its A/B assignments. A project that does not exist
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
			"install_log (project_id, install_id, first_day, platform, runtime, version, country)",
			"ON CONFLICT DO UPDATE SET first_day = MIN(first_day, excluded.first_day), country = COALESCE(country, excluded.country)",
			[...firsts.values()].map((e) => [projectId, e.install_id, e.day, e.platform, e.runtime, e.version, e.country]),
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

export const randomHex = (bytes: number) =>
	Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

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
			key = fixed?.key ?? `pk_${randomHex(18)}`;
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
