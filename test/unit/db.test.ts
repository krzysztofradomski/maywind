// The game store (src/db.ts): one game's rows only, appending events, and erasing a game.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	append,
	batchedReads,
	type EventRow,
	eraseInstall,
	eraseProject,
	projectQueries,
	projectQuery,
	pruneEvents,
	setUpGame,
} from "../../src/db.ts";
import {
	api,
	batch,
	type Created,
	count,
	countingQueries,
	env,
	now,
	oneRow,
	post,
	today,
	useWorker,
} from "../worker.ts";

useWorker({ seed: true });

test("projectQuery only sees the given project's rows", async () => {
	await post(batch({ key: "pk_b", install: "install-000b" }, { type: "design", name: "b-secret" }));
	const [a] = await projectQuery(env.DB, "A", "SELECT COUNT(*) AS n FROM ev");
	assert.equal(a.n, await count("A"));
	// even asking for the other project explicitly returns nothing
	const [leak] = await projectQuery(env.DB, "A", "SELECT COUNT(*) AS n FROM ev WHERE project_id = :other", {
		other: "B",
	});
	assert.equal(leak.n, 0);
	const viaCte = await projectQuery(
		env.DB,
		"A",
		"WITH x AS (SELECT name FROM ev) SELECT name FROM x WHERE name = 'b-secret'",
	);
	assert.equal(viaCte.length, 0);
	assert.equal(
		(await projectQuery(env.DB, "A", "SELECT COUNT(*) AS n FROM inst WHERE install_id = 'install-000b'"))[0].n,
		0,
	);
	assert.equal((await projectQuery(env.DB, "B", "SELECT COUNT(*) AS n FROM asg"))[0].n, 0);
	await env.DB.prepare(
		"INSERT INTO segment_members VALUES ('B', 'payers', 'install-000b') ON CONFLICT DO NOTHING",
	).run();
	assert.equal((await projectQuery(env.DB, "A", "SELECT COUNT(*) AS n FROM mem"))[0].n, 0);
	assert.equal(
		(await projectQuery(env.DB, "B", "SELECT segment FROM mem WHERE install_id = :i", { i: "install-000b" }))[0]
			.segment,
		"payers",
	);
	const [p] = await projectQuery(env.DB, "A", "SELECT id FROM project");
	assert.equal(p.id, "A");
});

test("each event in ev carries its rid, which grows with every event written", async () => {
	await post(batch({ install: "rid-install-1" }));
	await post(batch({ install: "rid-install-2" }));
	const rows = await projectQuery<{ rid: number; install_id: string }>(
		env.DB,
		"A",
		"SELECT rid, install_id FROM ev WHERE install_id IN ('rid-install-1', 'rid-install-2') ORDER BY rid",
	);
	assert.deepEqual(
		rows.map((r) => r.install_id),
		["rid-install-1", "rid-install-2"],
	);
	assert.ok(Number.isInteger(rows[0].rid) && rows[1].rid > rows[0].rid);
});

for (const table of [
	"users",
	"audit",
	"dashboard_templates",
	"job_runs",
	"settings",
	"channels",
	"status_days",
	"status_notes",
	"fx_rates",
	"ai_usage",
]) {
	test(`projectQuery refuses the deployment-wide ${table} table`, async () => {
		await assert.rejects(projectQuery(env.DB, "A", `SELECT * FROM ${table}`), /views, not tables/);
	});
}

test("reads started together go to D1 as one batch; the next wave is the next batch; a failed batch fails its reads", async () => {
	const events = async (game: string) =>
		(await projectQuery<{ n: number }>(env.DB, game, "SELECT COUNT(*) AS n FROM ev"))[0].n;
	const counted = countingQueries();
	const db = batchedReads(counted.env.DB);
	const [a, b, both, name] = await Promise.all([
		projectQuery<{ n: number }>(db, "A", "SELECT COUNT(*) AS n FROM ev"),
		projectQuery<{ n: number }>(db, "B", "SELECT COUNT(*) AS n FROM ev"),
		projectQueries<{ id: string }>(db, "A", [{ sql: "SELECT id FROM project", values: {} }]),
		db.prepare("SELECT name FROM projects WHERE id = ?").bind("B").first<{ name: string }>(),
	]);
	assert.deepEqual([a[0].n, b[0].n, both[0][0].id, name?.name], [await events("A"), await events("B"), "A", "Game B"]);
	assert.equal(counted.count(), 1, "four reads, one batch");
	// A read that waits on another goes in the next batch.
	const first = await projectQuery<{ id: string }>(db, "A", "SELECT id FROM project");
	await projectQuery(db, first[0].id, "SELECT 1 AS one");
	assert.equal(counted.count(), 3);
	assert.equal(await db.prepare("SELECT name FROM projects WHERE id = 'nope'").first(), null);
	const results = await Promise.allSettled([
		db.prepare("SELECT 1 AS one").all(),
		db.prepare("SELECT * FROM no_such_table").all(),
	]);
	assert.deepEqual(
		results.map((r) => r.status),
		["rejected", "rejected"],
	);
	// run() is not a read: it goes on its own.
	const before = counted.count();
	await db.prepare("SELECT 1").run();
	assert.equal(counted.count(), before + 1);
});

test("projectQuery refuses to name real tables", async () => {
	for (const sql of [
		"SELECT * FROM events",
		'SELECT * FROM main."events"',
		"SELECT * FROM install_log",
		"SELECT * FROM assignments",
		"SELECT * FROM projects",
		"SELECT * FROM configs",
		"SELECT * FROM ingest_health",
		"SELECT * FROM segments",
		"SELECT * FROM funnels",
		"SELECT * FROM error_groups",
		"SELECT * FROM shares",
		"SELECT * FROM segment_members",
		"SELECT * FROM sqlite_master",
		"SELECT 1; DELETE FROM ev",
		"PRAGMA table_info(ev)",
	])
		await assert.rejects(projectQuery(env.DB, "A", sql), /views, not tables/, sql);
	await assert.rejects(projectQuery(env.DB, "", "SELECT 1"), /projectId is required/);
});

test("projectQuery takes values by name and numbers the slots itself", async () => {
	const [row] = await projectQuery(env.DB, "A", "SELECT :b AS b, :a AS a, :b AS again, 'x:y' AS text, :unset AS n", {
		a: 1,
		b: "two",
		unset: undefined,
		unused: 9,
	});
	assert.deepEqual(row, { b: "two", a: 1, again: "two", text: "x:y", n: null });
	await assert.rejects(projectQuery(env.DB, "A", "SELECT :missing AS m", { a: 1 }), /no value for :missing/);
	await assert.rejects(projectQuery(env.DB, "A", "SELECT ?2 AS m", { a: 1 }), /by name/);
	// A colon inside a string or a comment is text, not a value.
	const [text] = await projectQuery(env.DB, "A", "SELECT 'at :noon, it''s :b' AS s, :b AS b -- not :this\n", { b: 2 });
	assert.deepEqual(text, { s: "at :noon, it's :b", b: 2 });
});

test("append derives each install's first day and starting platform from its earliest event", async () => {
	const ev = (install_id: string, ts: number, platform: string, version: string, runtime = "app") => ({
		install_id,
		session_id: `${install_id}-s`,
		platform,
		runtime,
		version,
		type: "session_start",
		name: null,
		status: null,
		value: null,
		item: null,
		currency: null,
		fields: null,
		detail: null,
		fp: null,
		country: "PL",
		ts,
		day: new Date(ts).toISOString().slice(0, 10),
	});
	const d = 86400000;
	await append(
		env.DB,
		"B",
		[
			ev("derive-0001", now, "ios", "2.0"),
			ev("derive-0001", now - 3 * d, "windows", "1.0", "browser"),
			ev("derive-0002", now - d, "linux", "1.5"),
		],
		[{ experiment: "x", install_id: "derive-0002", variant: "a", day: today }],
	);
	const rows = await projectQuery(
		env.DB,
		"B",
		"SELECT install_id, first_day, platform, runtime, version FROM inst WHERE install_id LIKE 'derive-%' ORDER BY install_id",
	);
	assert.deepEqual(rows, [
		{
			install_id: "derive-0001",
			first_day: new Date(now - 3 * d).toISOString().slice(0, 10),
			platform: "windows",
			runtime: "browser",
			version: "1.0",
		},
		{
			install_id: "derive-0002",
			first_day: new Date(now - d).toISOString().slice(0, 10),
			platform: "linux",
			runtime: "app",
			version: "1.5",
		},
	]);
	assert.equal(
		(await projectQuery(env.DB, "B", "SELECT COUNT(*) AS n FROM asg WHERE install_id = 'derive-0002'"))[0].n,
		1,
	);
	assert.equal(
		(await projectQuery(env.DB, "A", "SELECT COUNT(*) AS n FROM inst WHERE install_id LIKE 'derive-%'"))[0].n,
		0,
	);
	await assert.rejects(
		append(env.DB, "B", [{ ...ev("derive-0003", now, "windows", "1.0"), value: Infinity }], [], { generated: true }),
		/finite/,
	);
});

test("append writes nothing for a game that does not exist, so late events cannot outlive a deleted game", async () => {
	const row = {
		install_id: "install-late",
		session_id: "session-late",
		platform: "windows",
		runtime: "browser",
		version: "1.0.0",
		type: "design",
		name: "late",
		status: null,
		value: null,
		item: null,
		currency: null,
		fields: null,
		detail: null,
		fp: null,
		country: null,
		ts: now,
		day: today,
	};
	for (const generated of [false, true]) {
		await append(
			env.DB,
			"p_deleted",
			[row],
			[{ experiment: "x", install_id: "install-late", variant: "a", day: today }],
			{ generated },
		);
		for (const table of ["events", "install_log", "assignments"]) {
			assert.equal(
				(await oneRow<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = 'p_deleted'`)).n,
				0,
				`${table}, generated ${generated}`,
			);
		}
	}
});

// A new game with a row in every table that holds a game's data. The tables are found from the schema, so a table
// added later fails here until the test puts a row in it, and so until erasing and resetting decide about it.
async function gameInEveryTable(name: string) {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name } })).body;
	await post(batch({ key, install: `install-${id}`, ab: { any_test: "a" } }));
	await api(`/games/${id}/dashboards/d1`, { method: "PUT", body: { name: "D", layout: [{ metric: "dau" }] } });
	await api(`/games/${id}/config`, { method: "PUT", body: { values: { x: 1 } } });
	const def = { match: "all", rules: [{ kind: "first_seen", within_days: 7 }] };
	await api(`/games/${id}/segments/new`, { method: "PUT", body: { name: "New", def } });
	const alert = await api(`/games/${id}/alerts`, {
		method: "POST",
		body: { name: "Quiet", rule: { kind: "quiet", hours: 6 } },
	});
	assert.equal(alert.status, 201);
	const report = await api(`/games/${id}/reports`, {
		method: "POST",
		body: { name: "Weekly", schedule: { every: "week", hour: 8, weekday: 1 }, content: { summary: true } },
	});
	assert.equal(report.status, 201);
	// Funnels, error groups and share links get their routes in later tasks; until then a row is put in directly.
	await env.DB.batch([
		env.DB.prepare("INSERT INTO funnels VALUES (?, 'f', 'F', '{}', 0)").bind(id),
		env.DB.prepare("INSERT INTO error_groups (project_id, fp) VALUES (?, 'fp')").bind(id),
		env.DB.prepare("INSERT INTO shares VALUES (?, 's', ?, 'd1', 'u', 0, NULL, NULL)").bind(id, `hash-${id}`),
		// Segment membership is refreshed by a daily job (phase 4 Task 2); until then a row is put in directly.
		env.DB.prepare("INSERT INTO segment_members VALUES (?, 'payers', ?)").bind(id, `install-${id}`),
	]);
	await api(`/games/${id}/experiments`, {
		method: "PUT",
		body: {
			id: "any_test",
			status: "running",
			variants: [
				{ name: "a", weight: 1, values: {} },
				{ name: "b", weight: 1, values: {} },
			],
		},
	});

	const tables = (
		await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%project_id%'").all<{
			name: string;
		}>()
	).results.map((r) => r.name);
	const rows = async (t: string) =>
		(await oneRow<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t} WHERE project_id = ?`, id)).n;
	assert.ok(tables.length >= 6, tables.join());
	for (const t of tables) assert.ok((await rows(t)) > 0, `the test puts a row in ${t}`);
	return { id, key, tables, rows };
}

test("deleting a game erases it from every table and key that holds its data", async () => {
	const { id, key, tables, rows } = await gameInEveryTable("Doomed");
	assert.ok(await env.KEYS.get(`cfg:${id}`));

	assert.equal((await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Doomed" } })).status, 200);
	for (const t of tables) assert.equal(await rows(t), 0, `${t} is empty`);
	assert.equal((await oneRow("SELECT COUNT(*) AS n FROM projects WHERE id = ?", id)).n, 0);
	assert.equal(await env.KEYS.get(key), null);
	assert.equal(await env.KEYS.get(`cfg:${id}`), null);
});

test("resetting a game empties what was recorded and keeps its dashboards, segments, funnels, share links, alerts and reports", async () => {
	const { id, key, tables, rows } = await gameInEveryTable("Reset");
	await eraseProject(env.DB, env.KEYS, id, { reset: true });
	const kept = ["dashboards", "segments", "funnels", "shares", "alerts", "reports"];
	for (const t of tables)
		if (kept.includes(t)) assert.ok((await rows(t)) > 0, `${t} is kept`);
		else assert.equal(await rows(t), 0, `${t} is emptied`);
	assert.equal((await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM projects WHERE id = ?", id)).n, 1);
	assert.equal(await env.KEYS.get(key), id, "the game's key still works");
	assert.equal(await env.KEYS.get(`cfg:${id}`), null);
});

test("setUpGame checks permission before creating, but still resolves an existing setup key", async () => {
	const refuse = () => {
		throw new Error("Creation refused");
	};
	await assert.rejects(
		setUpGame(env.DB, env.KEYS, "Refused", "guarded-new-game", undefined, refuse),
		/Creation refused/,
	);
	assert.equal(
		(await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM projects WHERE setup_key = 'guarded-new-game'")).n,
		0,
	);
	const first = await setUpGame(env.DB, env.KEYS, "Existing", "guarded-existing-game");
	const retry = await setUpGame(env.DB, env.KEYS, "Ignored", "guarded-existing-game", undefined, refuse);
	assert.equal(retry.created, false);
	assert.equal(retry.id, first.id);
});

test("append stores JSON fields for bound and generated rows, readable only in the game's view", async () => {
	for (const generated of [false, true]) {
		const name = generated ? "generated-fields" : "bound-fields";
		const fields = JSON.stringify({ hero: "mage's", "a.b": "dotted", lvl: 3, boss: true });
		await append(
			env.DB,
			"A",
			[
				{
					install_id: "fields-0001",
					session_id: "fields-session",
					platform: "windows",
					runtime: "browser",
					version: "1",
					type: "design",
					name,
					status: null,
					value: null,
					item: null,
					currency: null,
					country: null,
					fields,
					detail: null,
					fp: null,
					ts: now,
					day: today,
				},
			],
			[],
			{ generated },
		);
		assert.deepEqual(
			await projectQuery(
				env.DB,
				"A",
				`SELECT fields, json_extract(fields, '$."' || :field || '"') AS hero, json_extract(fields, '$."' || :dotted || '"') AS dotted FROM ev WHERE name = :name`,
				{ field: "hero", dotted: "a.b", name },
			),
			[{ fields, hero: "mage's", dotted: "dotted" }],
		);
		assert.deepEqual(await projectQuery(env.DB, "B", "SELECT fields FROM ev WHERE name = :name", { name }), []);
	}
});

test("append stores error detail and fingerprint within the game", async () => {
	const { validate } = await import("../../src/validate.ts");
	const parsed = validate(
		batch({}, { type: "error", name: "stored-stack", status: undefined, detail: "at spawn (game.js:1:2)" }),
	);
	if ("error" in parsed) assert.fail(parsed.error);
	await append(
		env.DB,
		"A",
		parsed.rows.map((row) => ({ ...row, country: null, fp: "0123456789abcdef" })),
	);
	assert.deepEqual(
		await projectQuery(env.DB, "A", "SELECT detail, fp FROM ev WHERE name = :name", { name: "stored-stack" }),
		[{ detail: "at spawn (game.js:1:2)", fp: "0123456789abcdef" }],
	);
	assert.deepEqual(
		await projectQuery(env.DB, "B", "SELECT detail, fp FROM ev WHERE name = :name", { name: "stored-stack" }),
		[],
	);
});

test("erasing a game removes its health rows", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Health Doomed" } })).body;
	const rows = async () =>
		(await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM ingest_health WHERE project_id = ?", id)).n;
	await post(batch({ key, install: "install-health", sdk: "ts/1.0.0" }));
	await post(batch({ key, install: "install-health" }, { type: "design", name: "bad name" }));
	assert.equal(await rows(), 3, "ok, the SDK and the refusal");
	assert.equal((await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Health Doomed" } })).status, 200);
	assert.equal(await rows(), 0);
});

test("projectQuery reads the game's own health through its view, and no one else's", async () => {
	await post(batch({ sdk: "ts/1.0.0" }));
	const rows = await projectQuery<{ reason: string }>(env.DB, "A", "SELECT reason FROM health");
	assert.ok(rows.length > 0);
	assert.deepEqual(await projectQuery(env.DB, "nobody", "SELECT reason FROM health"), []);
});

// --- erasing one install, and a game's retention period

const stored = (install_id: string, day: string, type = "design"): EventRow => ({
	install_id,
	session_id: `${install_id}-s`,
	platform: "windows",
	runtime: "browser",
	version: "1.0.0",
	type,
	name: type === "design" ? "tap" : null,
	status: null,
	value: null,
	item: null,
	currency: null,
	fields: null,
	detail: null,
	fp: null,
	country: null,
	ts: Date.parse(`${day}T12:00:00Z`),
	day,
});
// Every table with an install_id column: an erasure must reach each of them.
const installTables = async () =>
	(
		await env.DB.prepare(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%install_id%' ORDER BY name",
		).all<{ name: string }>()
	).results.map((r) => r.name);
const rowsOf = async (table: string, game: string, install: string) =>
	(
		await oneRow<{ n: number }>(
			`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ? AND install_id = ?`,
			game,
			install,
		)
	).n;

test("eraseInstall removes the install everywhere and nothing else", async () => {
	const tables = await installTables();
	assert.deepEqual(tables, ["assignments", "events", "install_log", "segment_members"]);
	const gone = "erase-gone-1",
		kept = "erase-kept-1";
	for (const game of ["A", "B"])
		await append(
			env.DB,
			game,
			[stored(gone, today), stored(gone, today, "session_start"), stored(kept, today)],
			[
				{ experiment: "erase_exp", install_id: gone, variant: "a", day: today },
				{ experiment: "erase_exp", install_id: kept, variant: "b", day: today },
			],
		);
	await env.DB.batch(
		["A", "B"].flatMap((game) =>
			[gone, kept].map((install) =>
				env.DB.prepare("INSERT INTO segment_members VALUES (?, 'payers', ?)").bind(game, install),
			),
		),
	);
	for (const t of tables) assert.ok((await rowsOf(t, "A", gone)) > 0, `the test puts a row in ${t}`);

	const erased = await eraseInstall(env.DB, "A", gone);
	assert.deepEqual(erased, { events: 2, rows: 5, more: false });
	for (const t of tables) {
		assert.equal(await rowsOf(t, "A", gone), 0, `${t}: the install is gone`);
		assert.ok((await rowsOf(t, "A", kept)) > 0, `${t}: another install of the game stays`);
		assert.ok((await rowsOf(t, "B", gone)) > 0, `${t}: the same install id in another game stays`);
	}
	// Nothing of it is left: a second erasure finds nothing.
	assert.deepEqual(await eraseInstall(env.DB, "A", gone), { events: 0, rows: 0, more: false });
});

test("eraseInstall deletes a heavy install's events in chunks, and says more while some are left", async () => {
	const heavy = "erase-heavy-1";
	await append(
		env.DB,
		"B",
		Array.from({ length: 7 }, () => stored(heavy, today)),
		[{ experiment: "erase_exp", install_id: heavy, variant: "a", day: today }],
	);
	// Two chunks of three a call: 7 events take three calls, the install's other rows go with the first.
	const first = await eraseInstall(env.DB, "B", heavy, { chunk: 3, rounds: 2 });
	assert.deepEqual(first, { events: 6, rows: 8, more: true });
	assert.equal(await rowsOf("install_log", "B", heavy), 0, "it stops being an install at once");
	assert.equal(await rowsOf("events", "B", heavy), 1);
	assert.deepEqual(await eraseInstall(env.DB, "B", heavy, { chunk: 3, rounds: 2 }), {
		events: 1,
		rows: 1,
		more: false,
	});
	assert.equal(await rowsOf("events", "B", heavy), 0);
});

test("retention deletes only days before the cut-off", async () => {
	const day = (ago: number) => new Date(now - ago * 86_400_000).toISOString().slice(0, 10);
	await append(env.DB, "A", [stored("keep-r-1", day(30)), stored("old-r-1", day(31)), stored("old-r-2", day(400))]);
	await append(env.DB, "B", [stored("other-r-1", day(400))]);
	const left = async (game: string) =>
		(
			await env.DB.prepare(
				"SELECT install_id FROM events WHERE project_id = ? AND install_id LIKE '%-r-%' ORDER BY install_id",
			)
				.bind(game)
				.all<{ install_id: string }>()
		).results.map((r) => r.install_id);
	// A chunk of one: the first call takes one old day's event, the second the other, the third finds none.
	assert.equal(await pruneEvents(env.DB, "A", day(30), 1), 1);
	assert.equal(await pruneEvents(env.DB, "A", day(30), 1), 1);
	assert.equal(await pruneEvents(env.DB, "A", day(30), 1), 0);
	assert.deepEqual(await left("A"), ["keep-r-1"]);
	assert.deepEqual(await left("B"), ["other-r-1"], "another game's events stay");
	// The installs stay: retention removes events, not who played.
	assert.equal(await rowsOf("install_log", "A", "old-r-2"), 1);
});
