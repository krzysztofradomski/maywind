// A deployment that ran before accounts existed must keep working when it applies the newer migrations.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { getPlatformProxy } from "wrangler";
import { handle, now, type Rpc, today } from "../worker.ts";

const TOKEN = "s3cret";
let proxy: Awaited<ReturnType<typeof getPlatformProxy<Env>>>;
let env: Env;

async function apply(files: string[]) {
	const sql = files
		.map((f) => readFileSync(`migrations/${f}`, "utf8"))
		.join(";\n")
		.replace(/--.*$/gm, "");
	for (const stmt of sql
		.split(";")
		.map((s) => s.trim())
		.filter(Boolean))
		await env.DB.prepare(stmt).run();
}

before(async () => {
	proxy = await getPlatformProxy<Env>({ configPath: "wrangler.jsonc", persist: false });
	env = { ...proxy.env, ADMIN_TOKEN: TOKEN, INGEST_URL: "" };
	const migrations = readdirSync("migrations").sort();
	// The last migration before accounts.
	const before0004 = migrations.filter((f) => f < "0004");
	assert.deepEqual(before0004.slice(0, 3), ["0001_init.sql", "0002_project_setup.sql", "0003_studio.sql"]);
	await apply(before0004);
	await env.DB.prepare(
		"INSERT INTO projects (id, name, created_at, public_key) VALUES ('A', 'Game A', 0, 'pk_a')",
	).run();
	await env.KEYS.put("pk_a", "A");
	// Seed what the old deployment stored, without asking today's ingest code to write to its schema.
	const seeded = await env.DB.prepare(
		`INSERT INTO events (project_id, install_id, session_id, platform, runtime, version, type, name, status, ts, day)
		 VALUES ('A', 'install-0001', 'session-0001', 'windows', 'browser', '1.0.0', 'progress', 'level-1', 'complete', ?, ?)`,
	)
		.bind(now, today)
		.run();
	assert.equal(seeded.success, true, "the old schema still takes events");
	// An error from before fingerprints: no fp and no detail, which the old schema had no columns for.
	await env.DB.prepare(
		`INSERT INTO events (project_id, install_id, session_id, platform, runtime, version, type, name, status, ts, day)
		 VALUES ('A', 'install-0001', 'session-0001', 'windows', 'browser', '1.0.0', 'error', 'Old crash 12', 'error', ?, ?)`,
	)
		.bind(now, today)
		.run();
	await env.DB.prepare(
		`INSERT INTO install_log (project_id, install_id, first_day, platform, runtime, version)
		 VALUES ('A', 'install-0001', ?, 'windows', 'browser', '1.0.0')`,
	)
		.bind(today)
		.run();
	// Everything from accounts onward, as `wrangler d1 migrations apply` would.
	await apply(migrations.filter((f) => f >= "0004"));
});
after(() => proxy?.dispose());

const get = (path: string, headers: Record<string, string>) => handle(new Request(`http://x${path}`, { headers }), env);

type Me = { ok: boolean; kind: string; role: string; games: string };
type Games = { games: { id: string; week: number[] }[] };

test("the admin token still works as a Bearer token after the upgrade", async () => {
	const me = await get("/api/me", { authorization: `Bearer ${TOKEN}` });
	assert.equal(me.status, 200);
	const body = await me.json<Me>();
	assert.deepEqual([body.kind, body.role, body.games], ["admin_token", "owner", "*"]);
});

test("the admin token still works as a Basic password after the upgrade", async () => {
	const basic = `Basic ${btoa(`admin:${TOKEN}`)}`;
	const me = await get("/api/me", { authorization: basic });
	assert.equal(me.status, 200);
	assert.equal((await me.json<Me>()).kind, "admin_token");
});

test("a cookie signed before accounts existed still signs in", async () => {
	// Built here from the documented recipe, not with the Worker's own helper: the cookie is
	// `<issued>.` plus the hex HMAC-SHA256 of `maywind-session-v2:<issued>`, keyed by the admin token.
	const issued = String(Date.now() - 3600_000);
	const signature = createHmac("sha256", TOKEN).update(`maywind-session-v2:${issued}`).digest("hex");
	const me = await get("/api/me", { cookie: `mw_session=${issued}.${signature}` });
	assert.equal(me.status, 200);
	assert.equal((await me.json<Me>()).kind, "admin_token");
	const forged = await get("/api/me", { cookie: `mw_session=${issued}.${"0".repeat(64)}` });
	assert.equal(forged.status, 401);
});

test("MCP lists its tools with the admin token after the upgrade", async () => {
	const res = await handle(
		new Request("http://x/mcp", {
			method: "POST",
			headers: {
				authorization: `Bearer ${TOKEN}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		}),
		env,
	);
	assert.equal(res.status, 200);
	const { result } = await res.json<Rpc<{ tools: { name: string }[] }>>();
	assert.ok(result.tools.some((t) => t.name === "get_game_report"));
});

test("the game and its events read back after the upgrade", async () => {
	const list = await get("/api/games", { authorization: `Bearer ${TOKEN}` });
	assert.equal(list.status, 200);
	const game = (await list.json<Games>()).games.find((g) => g.id === "A");
	assert.ok(game, "game A is listed");
	assert.ok(
		game.week.some((n) => n >= 1),
		"its install shows in the week",
	);
	const stored = await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE project_id = 'A'").first<{ n: number }>();
	assert.ok((stored?.n ?? 0) >= 1);
	const none = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
	assert.equal(none?.n, 0, "no members until someone is invited");
});

// Games already shipped send the old batch (no ?k=, n, fields or sdk); games with the new SDK send the new one. After
// 0004 and 0005 both must be stored, counted on the game's health, and the new one stored once however often it comes.
test("old and new SDK batches are both stored after the upgrade, and the new one only once", async () => {
	const before = await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE project_id = 'A'").first<{ n: number }>();
	const old = {
		key: "pk_a",
		install: "install-0002",
		session: "session-old-01",
		platform: "android",
		runtime: "app",
		version: "1.0.0",
		events: [{ type: "progress", name: "level-2", status: "start", value: 3, ts: now }],
	};
	const fresh = {
		...old,
		install: "install-0003",
		session: "session-new-01",
		sdk: "ts/1.0.0",
		events: [
			{ type: "design", name: "shop:open", fields: { hero: "mage" }, n: 0, ts: now },
			{ type: "error", name: "boom", detail: "at /Users/ana/x.js", n: 1, ts: now },
		],
	};
	const postEvents = (path: string, body: unknown) =>
		handle(new Request(`http://x${path}`, { method: "POST", body: JSON.stringify(body) }), env);
	assert.equal((await postEvents("/v1/e", old)).status, 204, "the old format, without ?k=");
	assert.equal((await postEvents("/v1/e?k=pk_a", fresh)).status, 204, "the new format");

	const count = async () =>
		(await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE project_id = 'A'").first<{ n: number }>())?.n;
	assert.equal(await count(), (before?.n ?? 0) + 3);
	const row = await env.DB.prepare("SELECT * FROM events WHERE session_id = 'session-old-01'").first();
	assert.deepEqual(row, {
		project_id: "A",
		install_id: "install-0002",
		session_id: "session-old-01",
		platform: "android",
		runtime: "app",
		version: "1.0.0",
		type: "progress",
		name: "level-2",
		status: "start",
		value: 3,
		ts: now,
		day: today,
		country: null,
		item: null,
		currency: null,
		fields: null,
		detail: null,
		fp: null,
		n: null,
	});
	const ok = await env.DB.prepare(
		"SELECT n, sample FROM ingest_health WHERE project_id = 'A' AND day = ? AND reason = 'ok'",
	)
		.bind(today)
		.first();
	assert.deepEqual(ok, { n: 2, sample: null });

	assert.equal((await postEvents("/v1/e?k=pk_a", fresh)).status, 204, "a retried batch");
	assert.equal(await count(), (before?.n ?? 0) + 3, "is stored once");
});

// Phase 3 (0006): error groups and segments read rows stored before it.
test("an error stored before fingerprints is listed as an n_ group after the upgrade, and opens", async () => {
	const auth = { authorization: `Bearer ${TOKEN}` };
	const list = await get("/api/games/A/errors", auth);
	assert.equal(list.status, 200);
	type Group = { id: string; message: string; events: number; status: string };
	const old = (await list.json<{ groups: Group[] }>()).groups.find((g) => g.message === "Old crash 12");
	assert.ok(old, "the old error is a group");
	assert.match(old.id, /^n_[0-9a-f]{16}$/);
	assert.deepEqual([old.events, old.status], [1, "open"]);
	const one = await get(`/api/games/A/errors/${old.id}`, auth);
	assert.equal(one.status, 200);
	assert.equal((await one.json<{ group: Group }>()).group.message, "Old crash 12");
});

test("a segment counts installs from rows stored before the upgrade", async () => {
	const seg = (def: unknown) => `/api/games/A/segment-count?seg=${encodeURIComponent(JSON.stringify(def))}`;
	const did = {
		match: "all",
		rules: [{ kind: "did", event: { type: "progress", name: "level-1", status: "complete" } }],
	};
	const res = await get(seg(did), { authorization: `Bearer ${TOKEN}` });
	assert.equal(res.status, 200);
	assert.equal((await res.json<{ installs: number }>()).installs, 1, "install-0001, from the old schema");
	const windows = { match: "all", rules: [{ kind: "attr", attr: "platform", op: "is", values: ["windows"] }] };
	assert.equal(
		(await (await get(seg(windows), { authorization: `Bearer ${TOKEN}` })).json<{ installs: number }>()).installs,
		1,
	);
});

test("remote config answers with the default after the upgrade", async () => {
	const res = await get("/v1/c?k=pk_a", {});
	assert.equal(res.status, 200);
	assert.deepEqual(await res.json(), { v: 0, values: {}, experiments: [] });
});
