// The admin JSON API and sign-in (src/api.ts), and the headers the admin page ships with.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { mock, type TestContext, test } from "node:test";
import type { Dashboard } from "../../admin/src/lib.ts";
import { AI_DAILY_MESSAGES, AI_DAILY_PER_MEMBER, DEFAULT_MODEL } from "../../src/agent.ts";
import { hashPassword, userSession } from "../../src/auth.ts";
import type { Experiment } from "../../src/config.ts";
import { append, type EventRow, getSetting, putSetting } from "../../src/db.ts";
import type { RawEvent } from "../../src/export.ts";
import { CURRENCY_SETTING, ECB_90_DAYS, ECB_CURRENCIES, ECB_DAILY, FX_HISTORY, storeRates } from "../../src/fx.ts";
import { SHARE_REQUESTS, SIGN_IN_ACCOUNT } from "../../src/limit.ts";
import {
	api,
	batch,
	type Created,
	call,
	count,
	countingStatements,
	edgeCache,
	env,
	handle,
	oneRow,
	post,
	type Refusal,
	type Rpc,
	send,
	today,
	useWorker,
} from "../worker.ts";

const dashboards = async (game: string) =>
	(await api<{ dashboards: Dashboard[] }>(`/games/${game}/dashboards`)).body.dashboards;

useWorker({ seed: true });

test("sign-in tries are limited per address", async () => {
	for (const [body, address] of [
		[{ token: "wrong" }, "203.0.113.9"],
		[{ email: "missing@example.test", password: "wrong" }, "203.0.113.10"],
	] as const) {
		// Miniflare's rate limiter counts in wall-clock minutes, so a loop that crosses a minute boundary starts a new
		// count and gets more than ten 401s. Near the end of a minute, wait for the next one to start.
		const left = 60_000 - (Date.now() % 60_000);
		if (left < 10_000) await new Promise((r) => setTimeout(r, left + 50));
		const statuses: number[] = [];
		for (let i = 0; i < 12; i++)
			statuses.push(
				(
					await api("/login", {
						method: "POST",
						token: null,
						body,
						headers: { "cf-connecting-ip": address },
					})
				).status,
			);
		assert.deepEqual([...new Set(statuses)], [401, 429]);
		assert.equal(statuses.filter((s) => s === 401).length, 10);
	}
});

test(`one email takes ${SIGN_IN_ACCOUNT.limit} wrong passwords a minute from any number of addresses, then 429`, async () => {
	const left = 60_000 - (Date.now() % 60_000);
	if (left < 15_000) await new Promise((r) => setTimeout(r, left + 50));
	const tries = (email: string, from: number, n: number) =>
		Promise.all(
			Array.from(
				{ length: n },
				async (_, i) =>
					(
						await api("/login", {
							method: "POST",
							token: null,
							body: { email, password: "wrong" },
							headers: { "cf-connecting-ip": `198.18.${from}.${i}` },
						})
					).status,
			),
		);
	// Unknown, like a member's: the limit says nothing about who is one.
	const target = await tries("Target@Example.test", 1, SIGN_IN_ACCOUNT.limit + 3);
	assert.equal(target.filter((s) => s === 401).length, SIGN_IN_ACCOUNT.limit);
	assert.equal(target.filter((s) => s === 429).length, 3);
	assert.equal((await tries(" target@example.test", 2, 1))[0], 429, "the same email, written another way");
	assert.deepEqual(await tries("other@example.test", 1, 3), [401, 401, 401], "another email from the same addresses");
});

test("the admin API needs the token; signing in sets a cookie that works", async () => {
	assert.equal((await api("/games", { token: null })).status, 401);
	assert.equal((await api("/games", { token: "wrong" })).status, 401);
	assert.equal((await api("/login", { method: "POST", token: null, body: { token: "wrong" } })).status, 401);
	const login = await api("/login", { method: "POST", token: null, body: { token: "s3cret" } });
	assert.equal(login.status, 200);
	const cookie = login.headers.get("set-cookie") ?? "";
	assert.match(cookie, /HttpOnly/);
	assert.match(cookie, /SameSite=Strict/);
	assert.doesNotMatch(cookie, /s3cret/);
	const withCookie = { token: null, headers: { cookie: cookie.split(";")[0] } };
	assert.equal((await api("/games", withCookie)).status, 200);
	assert.equal((await api("/games", { token: null, headers: { cookie: "__Host-mw_session=forged" } })).status, 401);
	// a cookie older than 30 days is refused even if the browser kept it
	const old = String(Date.now() - 31 * 86400000);
	assert.equal(
		(
			await api("/games", {
				token: null,
				headers: { cookie: `__Host-mw_session=${old}.${cookie.split(";")[0].split(".")[1]}` },
			})
		).status,
		401,
	);
	// a write from another site is refused even with the cookie
	const cross = await api("/games", {
		...withCookie,
		method: "POST",
		body: { name: "X" },
		headers: { ...withCookie.headers, origin: "https://evil.example" },
	});
	assert.equal(cross.status, 403);
	assert.deepEqual(cross.body, { error: "Cross-origin request refused." });
	const proxied = await api("/games", {
		...withCookie,
		method: "POST",
		body: { name: "TLS proxy" },
		headers: { ...withCookie.headers, origin: "https://x" },
	});
	assert.equal(proxied.status, 201);
});

test("games can be created, renamed and deleted, and a new key ingests", async () => {
	const made = await api<Created>("/games", { method: "POST", body: { name: "Kite Runner" } });
	assert.equal(made.status, 201);
	assert.match(made.body.key, /^pk_[0-9a-f]{36}$/);
	assert.equal((await post(batch({ key: made.body.key, install: "install-kite" }))).status, 204);
	assert.equal(await count(made.body.id), 1);
	assert.equal(
		(await api<{ name: string }>(`/games/${made.body.id}`, { method: "PATCH", body: { name: "Kite Runner 2" } })).body
			.name,
		"Kite Runner 2",
	);
	assert.equal((await api(`/games/${made.body.id}`, { method: "DELETE", body: { confirm: "wrong" } })).status, 400);
	assert.equal(
		(await api(`/games/${made.body.id}`, { method: "DELETE", body: { confirm: "Kite Runner 2" } })).status,
		200,
	);
	assert.equal(await count(made.body.id), 0);
	assert.equal((await post(batch({ key: made.body.key }))).status, 403);
	assert.ok((await count("A")) > 0, "other games are untouched");
});

test("custom dashboards are saved per game", async () => {
	const layout = [
		{ metric: "dau", viz: "line", w: 6 },
		{ metric: "event_count", viz: "bar", w: 6, event: "shop:*" },
	];
	assert.equal((await api("/games/A/dashboards/mine", { method: "PUT", body: { name: "Mine", layout } })).status, 200);
	assert.equal(
		(await api("/games/A/dashboards/bad", { method: "PUT", body: { name: "Bad", layout: [{ metric: "nope" }] } }))
			.status,
		400,
	);
	assert.deepEqual(
		(await dashboards("A")).map((d) => [d.id, d.name, d.layout.length]),
		[["mine", "Mine", 2]],
	);
	assert.deepEqual(await dashboards("B"), []);
	await api("/games/A/dashboards/mine", { method: "DELETE" });
	assert.deepEqual(await dashboards("A"), []);
});

test("a game's dashboards are put in order and hidden, for that game only", async () => {
	type Arranged = { order: string[]; hidden: string[] };
	const read = async (game: string) => {
		const { order, hidden } = (await api<Arranged>(`/games/${game}/dashboards`)).body;
		return { order, hidden };
	};
	const put = (body: unknown) => api<Refusal>("/games/A/dashboards", { method: "PUT", body });
	assert.deepEqual(await read("A"), { order: [], hidden: [] }, "as they ship until someone arranges them");
	assert.equal((await put({ order: ["quality", "mine", "retention"], hidden: ["economy"] })).status, 200);
	assert.deepEqual(await read("A"), { order: ["quality", "mine", "retention"], hidden: ["economy"] });
	assert.deepEqual(await read("B"), { order: [], hidden: [] });

	for (const bad of [
		{},
		{ order: ["quality"] },
		{ order: "quality", hidden: [] },
		{ order: ["no spaces"], hidden: [] },
		{ order: [1], hidden: [] },
		{ order: ["quality", "quality"], hidden: [] },
		{ order: [], hidden: Array.from({ length: 501 }, (_, i) => `d${i}`) },
	]) {
		const refused = await put(bad);
		assert.equal(refused.status, 400, JSON.stringify(bad).slice(0, 80));
		assert.match(refused.body.error, /order and hidden/);
	}
	assert.deepEqual((await read("A")).hidden, ["economy"], "a refused change leaves it as it was");
	assert.equal((await put({ order: [], hidden: [] })).status, 200);
	assert.deepEqual(await read("A"), { order: [], hidden: [] });
});

test("signing out clears the cookie, Basic auth carries the token, and a body that is not JSON is refused", async () => {
	const out = await api("/logout", { method: "POST", token: null });
	assert.match(out.headers.get("set-cookie") ?? "", /^__Host-mw_session=;.*Max-Age=0/);
	const basic = (password: string) =>
		send("/api/me", { headers: { authorization: `Basic ${btoa(`anyone:${password}`)}` } });
	assert.equal((await basic("s3cret")).status, 200);
	assert.equal((await basic("wrong")).status, 401);
	assert.equal((await send("/api/me", { headers: { authorization: "Basic %%%" } })).status, 401);
	const notJson = await send("/api/games", {
		method: "POST",
		body: "name=x",
		headers: { authorization: "Bearer s3cret" },
	});
	assert.equal(notJson.status, 400);
	assert.match((await notJson.json<Refusal>()).error, /JSON object/);
	assert.equal((await api("/games", { method: "POST", body: ["x"] })).status, 400);
	assert.equal((await api("/nowhere")).status, 404);
});

test("an unexpected failure answers plainly and leaks nothing, to the admin and to an agent", async () => {
	// A database that fails on first use stands in for the real one; it has none of its other methods.
	const failing = {
		prepare() {
			throw new Error("SECRET internals: table events at 10.0.0.7");
		},
	};
	const broken: Env = { ...env, DB: failing as unknown as D1Database };
	const realError = console.error;
	console.error = () => {};
	try {
		const res = await handle(
			new Request("http://x/api/games", { headers: { authorization: "Bearer s3cret" } }),
			broken,
		);
		assert.equal(res.status, 500);
		assert.doesNotMatch(await res.text(), /SECRET|10\.0\.0\.7/);
		const rpc = await handle(
			new Request("http://x/mcp", {
				method: "POST",
				headers: { authorization: "Bearer s3cret" },
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 7,
					method: "tools/call",
					params: { name: "list_games", arguments: {} },
				}),
			}),
			broken,
		);
		const reply = await rpc.json<Rpc<unknown>>();
		assert.equal(reply.id, 7);
		assert.equal(reply.error?.code, -32603);
		assert.doesNotMatch(JSON.stringify(reply), /SECRET|10\.0\.0\.7/);
	} finally {
		console.error = realError;
	}
});

test("the admin page carries no inline script, and ships a content policy that would refuse one", () => {
	const html = readFileSync("public/index.html", "utf8");
	assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, "every script has a src");
	assert.doesNotMatch(html, /\son[a-z]+=|style=/, "no inline handlers or styles");
	const headers = readFileSync("public/_headers", "utf8");
	const csp = headers.match(/^\/\*\n(?: {2}.*\n)*? {2}Content-Security-Policy: (.*)$/m)?.[1] ?? "";
	for (const part of ["default-src 'self'", "script-src 'self'", "frame-ancestors 'none'", "base-uri 'none'"])
		assert.ok(csp.includes(part), `${part} in "${csp}"`);
	assert.doesNotMatch(
		csp.replace(/style-src[^;]*/, ""),
		/unsafe-inline|unsafe-eval|\*/,
		"scripts are never allowed inline",
	);
	assert.match(headers, /X-Content-Type-Options: nosniff/);
	assert.match(headers, /Referrer-Policy: no-referrer/);
	assert.match(headers, /Strict-Transport-Security: max-age=31536000\n/);
});

test("a name that is not text is refused, never stored as [object Object]", async () => {
	for (const name of [{}, ["Kite"], true, null]) {
		const made = await api<Refusal>("/games", { method: "POST", body: { name } });
		assert.equal(made.status, 400, `a name of ${JSON.stringify(name)}`);
		assert.match(made.body.error, /Give the game a name/);
	}
	assert.equal((await api("/games/A", { method: "PATCH", body: { name: { toString: 1 } } })).status, 400);
	const board = await api("/games/A/dashboards/odd", { method: "PUT", body: { name: {}, layout: [] } });
	assert.equal(board.status, 200);
	const saved = (await dashboards("A")).find((d) => d.id === "odd");
	assert.equal(saved?.name, "Untitled");
	const exp = {
		id: "odd_goal",
		variants: [
			{ name: "a", weight: 1 },
			{ name: "b", weight: 1 },
		],
	};
	const bad = await api<Refusal>("/games/A/experiments", { method: "PUT", body: { ...exp, name: {}, goal: {} } });
	assert.equal(bad.status, 400);
	assert.match(bad.body.error, /Goal must be a custom event name/);
	const ok = await api("/games/A/experiments", { method: "PUT", body: { ...exp, name: {} } });
	assert.equal(ok.status, 200);
	const stored = (await api<{ experiments: Experiment[] }>("/games/A/experiments")).body.experiments.find(
		(e) => e.id === "odd_goal",
	);
	assert.equal(stored?.name, "odd_goal", "a name that is not text falls back to the id");
});

test("the public demo's address says it is the demo and serves no data at all, to anyone", async () => {
	await env.DB.prepare(
		"INSERT INTO projects (id, name, created_at, public_key) VALUES ('demo', 'Paper Kites (demo)', 0, 'pk_demo')",
	).run();
	await env.KEYS.put("pk_demo", "demo");
	assert.equal((await post(batch({ key: "pk_demo", install: "install-demo1" }))).status, 204);
	// A database that fails on any use: the demo's address must never get as far as asking it anything.
	const untouchable = {
		prepare() {
			throw new Error("the demo address reached the database");
		},
	};
	const open: Env = { ...env, DEMO_HOST: "demo.x", DB: untouchable as unknown as D1Database };
	const visit = (path: string, init?: RequestInit) => handle(new Request(`http://demo.x${path}`, init), open);
	const asOwner = { authorization: "Bearer s3cret" };

	const me = await visit("/api/me");
	assert.equal(me.status, 200);
	assert.deepEqual(await me.json(), { ok: true, viewer: true, demo_id: "demo" });

	const document = await visit("/api/openapi.json");
	assert.equal(document.status, 200);
	assert.equal(document.headers.get("cache-control"), "private, max-age=300");
	assert.equal((await visit("/api/openapi.json", { method: "POST" })).status, 403);

	// No game's data, the demo game's included, with or without the owner's token. The app shows canned files.
	for (const path of [
		"/api/games",
		"/api/games/demo",
		"/api/games/demo/summary",
		"/api/games/demo/metrics/dau",
		"/api/games/demo/live",
		"/api/games/demo/dashboards",
		"/api/games/demo/config",
		"/api/games/demo/experiments",
		"/api/games/A",
		"/api/games/A/summary",
		"/api/games/B/metrics/top_errors",
		"/api/games/demo/../A/summary",
		"/api/nowhere",
	]) {
		for (const headers of [{}, asOwner]) {
			const res = await visit(path, { headers });
			assert.equal(res.status, 403, path);
			assert.doesNotMatch(await res.text(), /Game A|Game B|only-in-B|Paper Kites/, path);
		}
	}

	// Nothing can be changed, not even by the owner: this address never looks at a token.
	const writes: [string, string, unknown?][] = [
		["POST", "/api/me"],
		["POST", "/api/games", { name: "X" }],
		["POST", "/api/login", { token: "s3cret" }],
		["POST", "/api/logout"],
		["POST", "/api/demo", { part: 0 }],
		["PATCH", "/api/games/demo", { name: "Renamed" }],
		["DELETE", "/api/games/demo", { confirm: "Paper Kites (demo)" }],
		["POST", "/api/games/demo/simulate"],
		["PUT", "/api/games/demo/dashboards/mine", { name: "Mine", layout: [{ metric: "dau" }] }],
		["PUT", "/api/games/demo/config", { values: { speed: 2 } }],
		["PUT", "/api/games/demo/experiments", { id: "x", variants: [] }],
	];
	for (const [method, path, body] of writes) {
		for (const headers of [{}, asOwner]) {
			const res = await visit(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
			assert.equal(res.status, 403, `${method} ${path}`);
			assert.equal(res.headers.get("set-cookie"), null, "no session is ever started here");
		}
	}
	const rpc = await visit("/mcp", {
		method: "POST",
		headers: asOwner,
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
	});
	assert.equal(rpc.status, 404, "the MCP server is not on this address");

	// On the admin's own address nothing has changed: a visitor has to sign in, the owner works as before, and
	// the demo game in the database is the owner's to look at.
	const real: Env = { ...env, DEMO_HOST: "demo.x" };
	assert.equal((await handle(new Request("http://x/api/games/demo/summary"), real)).status, 401);
	assert.equal((await handle(new Request("http://x/api/games/demo", { headers: asOwner }), real)).status, 200);
	// A deployment that names no demo address serves no one without a token.
	assert.equal((await handle(new Request("http://demo.x/api/me"), env)).status, 401);
});

async function account(id: string, disabled: number | null = null) {
	const { hash, salt } = await hashPassword("correct password");
	await env.DB.prepare(
		"INSERT INTO users (id, email, name, role, games, pw_hash, pw_salt, created_at, disabled_at) VALUES (?, ?, 'Editor', 'viewer', '[\"A\"]', ?, ?, 0, ?)",
	)
		.bind(id, `${id}@example.test`, hash, salt, disabled)
		.run();
}

test("a user signs in with email and password and gets their own role", async () => {
	await account("login-user");
	const login = await api("/login", {
		method: "POST",
		token: null,
		body: { email: "  LOGIN-USER@EXAMPLE.TEST  ", password: "correct password" },
	});
	assert.equal(login.status, 200);
	const cookie = login.headers.get("set-cookie") ?? "";
	assert.match(cookie, /^__Host-mw_session=u\./);
	assert.match(cookie, /HttpOnly;.*SameSite=Strict; Max-Age=2592000/);
	const me = await api("/me", { token: null, headers: { cookie: cookie.split(";")[0] } });
	assert.equal(me.status, 200);
	assert.deepEqual(me.body, {
		ok: true,
		id: "login-user",
		kind: "user",
		name: "Editor",
		role: "viewer",
		games: ["A"],
		ingest_url: "http://x",
		demo_id: "demo",
		access: false,
		features: { email: false, ai: false },
	});
	const auth = { token: null, headers: { cookie: cookie.split(";")[0] } };
	const games = await api<{ games: { id: string }[] }>("/games", auth);
	assert.equal(games.status, 200);
	assert.deepEqual(
		games.body.games.map((g) => g.id),
		["A"],
	);
	assert.equal((await api("/games/A", auth)).status, 200);
	const hidden = await api<Refusal>("/games/B", auth);
	assert.equal(hidden.status, 404);
	assert.equal(hidden.body.error, "No such game.");
	assert.equal(
		(await api("/me", { ...auth, method: "POST", headers: { ...auth.headers, origin: "http://x" } })).status,
		404,
	);
});

test("API tokens can read games and stop working with their owner", async () => {
	await account("token-owner");
	const token = "mw_owned_secret";
	const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("hex");
	await env.DB.prepare(
		"INSERT INTO api_tokens (id, hash, name, user_id, role, games, created_at) VALUES ('owned', ?, 'Agent', 'token-owner', 'owner', '*', 0)",
	)
		.bind(hash)
		.run();
	const me = await api<{ kind: string }>("/me", { token });
	assert.equal(me.status, 200);
	assert.equal(me.body.kind, "api_token");
	assert.equal((await api("/games", { token })).status, 200);
	await env.DB.prepare("UPDATE users SET disabled_at = 0 WHERE id = 'token-owner'").run();
	assert.equal((await api("/me", { token })).status, 401);
	await env.DB.prepare("UPDATE users SET disabled_at = NULL WHERE id = 'token-owner'").run();
	assert.equal((await api("/me", { token })).status, 200);
	await env.DB.prepare("DELETE FROM users WHERE id = 'token-owner'").run();
	assert.equal((await api("/me", { token })).status, 401);
});

test("bumping gen ends the user's sessions", async () => {
	await account("generation-user");
	const cookie = `__Host-mw_session=${await userSession(env, "generation-user", 0)}`;
	assert.equal((await api("/me", { token: null, headers: { cookie } })).status, 200);
	await env.DB.prepare("UPDATE users SET gen = gen + 1 WHERE id = 'generation-user'").run();
	assert.equal((await api("/me", { token: null, headers: { cookie } })).status, 401);
});

test("a disabled user is refused", async () => {
	await account("disabled-user", 0);
	assert.equal(
		(
			await api("/login", {
				method: "POST",
				token: null,
				body: { email: "disabled-user@example.test", password: "correct password" },
			})
		).status,
		401,
	);
	assert.equal(
		(
			await api("/me", {
				token: null,
				headers: { cookie: `__Host-mw_session=${await userSession(env, "disabled-user", 0)}` },
			})
		).status,
		401,
	);
});

test("the pre-accounts admin cookie still works", async () => {
	// Built here, not with sessionValue, so a change to how the Worker signs can't also change what this expects.
	const issued = String(Date.now());
	const signature = createHmac("sha256", env.ADMIN_TOKEN).update(`maywind-session-v2:${issued}`).digest("hex");
	const me = await api<{ role: string; kind: string }>("/me", {
		token: null,
		headers: { cookie: `__Host-mw_session=${issued}.${signature}` },
	});
	assert.equal(me.status, 200);
	assert.equal(me.body.role, "owner");
	assert.equal(me.body.kind, "admin_token");
});

test("wrong password and unknown email answer the same", async () => {
	await account("wrong-password");
	const login = (email: string) => api("/login", { method: "POST", token: null, body: { email, password: "wrong" } });
	const wrong = await login("wrong-password@example.test");
	const unknown = await login("unknown@example.test");
	assert.equal(wrong.status, 401);
	assert.equal(unknown.status, 401);
	assert.deepEqual(unknown.body, wrong.body);
	assert.equal(unknown.headers.get("set-cookie"), null);
});

// --- saved segments

type Saved = { id: string; name: string; def: unknown; updated_at: number };
const LINUX = { match: "all", rules: [{ kind: "attr", attr: "platform", op: "is", values: ["linux"] }] };
const day = () => new Date().toISOString().slice(0, 10);
const dauToday = (game: string, extra = "") =>
	api<{ total: number | null } & Refusal>(`/games/${game}/metrics/dau?from=${day()}&to=${day()}${extra}`);

test("a saved segment narrows the metric route", async () => {
	// Game A has the seeded Windows install; one more plays on Linux today.
	assert.equal((await post(batch({ install: "install-linux", platform: "linux" }))).status, 204);
	const put = await api<{ segment: Saved }>("/games/A/segments/linux_players", {
		method: "PUT",
		body: { name: "Linux players", def: LINUX },
	});
	assert.equal(put.status, 200);
	assert.equal(put.body.segment.name, "Linux players");
	const list = (await api<{ segments: Saved[] }>("/games/A/segments")).body.segments;
	assert.deepEqual(
		list.map((s) => [s.id, s.name, s.def]),
		[["linux_players", "Linux players", LINUX]],
	);
	const all = (await dauToday("A")).body.total ?? 0;
	assert.ok(all >= 2, `everyone today: ${all}`);
	assert.equal((await dauToday("A", "&segment=linux_players")).body.total, 1);
	// The same definition sent inline narrows the same way.
	assert.equal((await dauToday("A", `&seg=${encodeURIComponent(JSON.stringify(LINUX))}`)).body.total, 1);
	const summary = await api<{ current: { active_installs: number } }>(
		`/games/A/summary?from=${day()}&to=${day()}&segment=linux_players`,
	);
	assert.equal(summary.body.current.active_installs, 1);
	// The Segments page's live count: matching installs over the last 30 days.
	assert.deepEqual((await api("/games/A/segment-count?segment=linux_players")).body, {
		installs: 1,
		from: new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10),
		to: day(),
	});
	assert.equal(
		(await api<{ installs: number }>(`/games/A/segment-count?seg=${encodeURIComponent(JSON.stringify(LINUX))}`)).body
			.installs,
		1,
	);

	// A definition from outside is checked: its fix is the answer, and nothing is saved.
	const bad = await api<Refusal>("/games/A/segments/bad", {
		method: "PUT",
		body: { name: "Bad", def: { match: "all", rules: [{ kind: "sql", q: "1" }] } },
	});
	assert.equal(bad.status, 400);
	assert.match(bad.body.error, /^Rule 1: kind must be one of/);
	assert.equal((await api("/games/A/segments/x", { method: "PUT", body: { name: "", def: LINUX } })).status, 400);
	assert.equal(
		(await api("/games/A/segments/no spaces", { method: "PUT", body: { name: "N", def: LINUX } })).status,
		404,
	);
	assert.equal((await api<{ segments: Saved[] }>("/games/A/segments")).body.segments.length, 1, "only the good one");
	for (const [extra, why] of [
		[`&seg=${encodeURIComponent(JSON.stringify({ match: "all", rules: [] }))}`, /Add at least one rule/],
		["&seg=%7Bnot%20json", /seg must be a segment definition as JSON/],
		[`&seg=${encodeURIComponent(JSON.stringify({ ...LINUX, pad: "x".repeat(2100) }))}`, /at most 2 KB/],
		[
			`&segment=linux_players&seg=${encodeURIComponent(JSON.stringify(LINUX))}`,
			/Send either segment .* or seg .*, not both/,
		],
	] as const) {
		const refused = await dauToday("A", extra);
		assert.equal(refused.status, 400, extra);
		assert.match(refused.body.error, why);
	}

	// A segment belongs to its game: B can't list it, use it, count it or delete it.
	assert.deepEqual((await api<{ segments: Saved[] }>("/games/B/segments")).body.segments, []);
	assert.equal((await dauToday("B", "&segment=linux_players")).status, 404);
	assert.equal((await api("/games/B/segment-count?segment=linux_players")).status, 404);
	assert.equal((await api("/games/B/segments/linux_players", { method: "DELETE" })).status, 200);
	assert.equal((await dauToday("A", "&segment=linux_players")).body.total, 1, "A's segment is still there");
	// B saving the same id makes B's own segment and leaves A's unchanged.
	const everyone = { match: "all", rules: [{ kind: "spent", op: ">=", amount: 0 }] };
	const putB = await api("/games/B/segments/linux_players", { method: "PUT", body: { name: "B's", def: everyone } });
	assert.equal(putB.status, 200);
	assert.deepEqual(
		(await api<{ segments: Saved[] }>("/games/A/segments")).body.segments.map((s) => [s.name, s.def]),
		[["Linux players", LINUX]],
	);
	assert.equal((await dauToday("A", "&segment=linux_players")).body.total, 1, "A's still narrows to Linux");
	await api("/games/B/segments/linux_players", { method: "DELETE" });

	assert.equal((await api("/games/A/segments/linux_players", { method: "DELETE" })).status, 200);
	assert.deepEqual((await api<{ segments: Saved[] }>("/games/A/segments")).body.segments, []);
});

test("an impossible calendar day answers 400, never a 500 or a quiet move to another day", async () => {
	const matcher = (m: object) => encodeURIComponent(JSON.stringify(m));
	const retention = `start=${matcher({ type: "session_start" })}&back=${matcher({ type: "session_start" })}`;
	for (const path of [
		"/games/A/errors",
		"/games/A/errors/0123456789abcdef",
		`/games/A/metrics/event_retention?${retention}`,
		"/games/A/summary",
		"/games/A/metrics/dau",
	])
		for (const days of [
			"from=2026-11-01&to=2026-13-01",
			"from=2026-02-31&to=2026-03-05",
			"from=2026-03-01&to=2026-02-30",
		]) {
			const sep = path.includes("?") ? "&" : "?";
			const res = await api<Refusal>(`${path}${sep}${days}`);
			assert.deepEqual(
				[res.status, res.body.error],
				[400, "from and to must be YYYY-MM-DD days, from before to."],
				`${path} ${days}`,
			);
		}
});

test("an unknown segment id answers 404 with how to list segments", async () => {
	for (const path of [
		"/games/A/metrics/dau?segment=nope",
		"/games/A/summary?segment=nope",
		"/games/A/segment-count?segment=nope",
	]) {
		const res = await api<Refusal>(path);
		assert.equal(res.status, 404, path);
		assert.equal(res.body.error, 'No segment "nope" in this game. GET /api/games/A/segments lists them.');
	}
	assert.equal((await api<Refusal>("/games/A/segment-count")).status, 400, "the count needs a segment");
});

test("a deleted segment used in a dashboard widget falls back to unsegmented with a note", async () => {
	await api("/games/A/segments/short_lived", { method: "PUT", body: { name: "Short-lived", def: LINUX } });
	const layout = [
		{ metric: "dau", segment: "short_lived" },
		{ metric: "dau", segment: "never_was" },
		{ metric: "dau" },
	];
	assert.equal((await api("/games/A/dashboards/seg", { method: "PUT", body: { name: "Seg", layout } })).status, 200);
	const widgets = async () => (await dashboards("A")).find((d) => d.id === "seg")?.layout ?? [];
	assert.deepEqual(
		(await widgets()).map((w) => [w.segment ?? null, w.segment_deleted ?? false]),
		[
			["short_lived", false],
			["never_was", true],
			[null, false],
		],
	);
	await api("/games/A/segments/short_lived", { method: "DELETE" });
	const [gone] = await widgets();
	// The widget keeps its segment's id (saving the segment again brings it back) and is told the segment is gone, so
	// the admin draws it unsegmented under the note "segment deleted". Only an explicit segment= request is a 404.
	assert.deepEqual([gone.segment, gone.segment_deleted], ["short_lived", true]);
	assert.equal((await dauToday("A", "&segment=short_lived")).status, 404);
	assert.equal((await dauToday("A")).status, 200);
	// The admin saves back the layout it read, flag included: the flag is the server's to work out, so it isn't stored.
	await api("/games/A/dashboards/seg", { method: "PUT", body: { name: "Seg", layout: await widgets() } });
	const stored = await env.DB.prepare("SELECT layout FROM dashboards WHERE project_id = 'A' AND id = 'seg'").first<{
		layout: string;
	}>();
	assert.deepEqual(JSON.parse(stored?.layout ?? "null"), layout);
	// A widget's segment must be a segment id.
	const bad = await api<Refusal>("/games/A/dashboards/seg", {
		method: "PUT",
		body: { name: "Seg", layout: [{ metric: "dau", segment: "no spaces" }] },
	});
	assert.equal(bad.status, 400);
	assert.match(bad.body.error, /segment/);
	await api("/games/A/dashboards/seg", { method: "DELETE" });
});

// --- saved funnels

type Funnel = { rows: { step: string; installs: number; platform?: string }[] };
const OPEN_BUY = {
	steps: [
		{ type: "design", name: "fn:open" },
		{ type: "design", name: "fn:buy" },
	],
	window_hours: 24,
};

test("a saved funnel runs on the metric route, narrowed by a segment, in its own game only", async () => {
	const t = Date.now() - 60000;
	for (const [install, platform] of [
		["install-fw", "windows"],
		["install-fl", "linux"],
	])
		await post(
			batch({
				install,
				session: `session-${install}`,
				platform,
				events: [
					{ type: "design", name: "fn:open", ts: t },
					{ type: "design", name: "fn:buy", ts: t + 1000 },
				],
			}),
		);
	const put = await api<{ funnel: Saved }>("/games/A/funnels/shop", {
		method: "PUT",
		body: { name: "Shop", def: OPEN_BUY },
	});
	assert.equal(put.status, 200);
	assert.deepEqual(
		(await api<{ funnels: Saved[] }>("/games/A/funnels")).body.funnels.map((f) => [f.id, f.name, f.def]),
		[["shop", "Shop", OPEN_BUY]],
	);
	const run = (game: string, extra = "") =>
		api<Funnel & Refusal>(`/games/${game}/metrics/custom_funnel?funnel=shop${extra}`);
	const counts = (r: { body: Funnel }) => r.body.rows.map((x) => x.installs);
	assert.deepEqual(counts(await run("A")), [2, 2]);
	// A segment narrows a funnel like any metric, saved or sent along.
	await api("/games/A/segments/linux_only", { method: "PUT", body: { name: "Linux", def: LINUX } });
	assert.deepEqual(counts(await run("A", "&segment=linux_only")), [1, 1]);
	assert.deepEqual(counts(await run("A", `&seg=${encodeURIComponent(JSON.stringify(LINUX))}`)), [1, 1]);
	await api("/games/A/segments/linux_only", { method: "DELETE" });
	const byPlatform = await run("A", "&dim=platform");
	assert.deepEqual(
		byPlatform.body.rows.map((r) => r.platform),
		["linux", "linux", "windows", "windows"],
		"larger first, then by name",
	);
	assert.equal((await run("A", "&dim=name")).status, 400, "only the install's own breakdowns");

	// A funnel belongs to its game.
	assert.deepEqual((await api<{ funnels: Saved[] }>("/games/B/funnels")).body.funnels, []);
	assert.equal((await run("B")).status, 404);
	assert.equal((await api("/games/B/funnels/shop", { method: "DELETE" })).status, 200);
	assert.deepEqual(counts(await run("A")), [2, 2], "A's funnel is still there");

	// A definition from outside is checked, and its fix is the answer.
	for (const [def, why] of [
		[{ ...OPEN_BUY, steps: [OPEN_BUY.steps[0]] }, /A funnel has 2 to 10 steps; this one has 1/],
		[{ ...OPEN_BUY, window_hours: 721 }, /window_hours must be a whole number of hours from 1 to 720/],
		[{ ...OPEN_BUY, steps: [OPEN_BUY.steps[0], { type: "click" }] }, /^Step 2: event type must be one of/],
	] as const) {
		const bad = await api<Refusal>("/games/A/funnels/bad", { method: "PUT", body: { name: "Bad", def } });
		assert.equal(bad.status, 400, JSON.stringify(def));
		assert.match(bad.body.error, why);
	}
	assert.equal((await api("/games/A/funnels/x", { method: "PUT", body: { name: "", def: OPEN_BUY } })).status, 400);
	assert.equal((await api<{ funnels: Saved[] }>("/games/A/funnels")).body.funnels.length, 1, "only the good one");

	// The custom funnel needs a funnel to run.
	const none = await api<Refusal>("/games/A/metrics/custom_funnel");
	assert.equal(none.status, 400);
	assert.match(none.body.error, /needs a funnel: send funnel=/);

	assert.equal((await api("/games/A/funnels/shop", { method: "DELETE" })).status, 200);
	assert.equal((await run("A")).status, 404);
});

test("an unknown funnel id answers 404 with how to list funnels", async () => {
	const res = await api<Refusal>("/games/A/metrics/custom_funnel?funnel=nope");
	assert.equal(res.status, 404);
	assert.equal(res.body.error, 'No funnel "nope" in this game. GET /api/games/A/funnels lists them.');
	assert.equal((await api<Refusal>("/games/A/metrics/custom_funnel?funnel=no%20spaces")).status, 400);
});

// --- retention from any start event

test("retention from an event takes start= and back= as JSON matchers, and refuses a bad one with how to fix it", async () => {
	const t = Date.now() - 2 * 86400000;
	await post(
		batch({
			install: "install-rt1",
			session: "session-rt1",
			events: [
				{ type: "design", name: "rt:start", ts: t },
				{ type: "session_start", ts: t + 86400000 },
			],
		}),
	);
	const start = JSON.stringify({ type: "design", name: "rt:start" });
	const back = JSON.stringify({ type: "session_start" });
	const run = (qs: string) =>
		api<{ kind: string; series: { values: (number | null)[] }[]; error: string }>(
			`/games/A/metrics/event_retention?${qs}`,
		);
	const ok = await run(new URLSearchParams({ start, back }).toString());
	assert.equal(ok.status, 200);
	assert.equal(ok.body.kind, "curve");
	// A segment narrows it like any metric.
	const seg = JSON.stringify({ match: "all", rules: [{ kind: "attr", attr: "platform", op: "is", values: ["ios"] }] });
	assert.equal((await run(new URLSearchParams({ start, back, seg }).toString())).status, 200);

	const refused: [Record<string, string>, RegExp][] = [
		[{}, /needs a start and a return event: send start=/],
		[{ start }, /Send both start and back/],
		[{ back }, /Send both start and back/],
		[{ start: "{nope", back }, /start must be an event matcher as JSON/],
		[{ start, back: "[1]" }, /back: event must be an object/],
		[{ start: JSON.stringify({ type: "click" }), back }, /start: event type must be one of/],
		[
			{ start, back: JSON.stringify({ type: "session_start", name: "x" }) },
			/back: a session_start event takes no name/,
		],
		[{ start: JSON.stringify({ type: "design", name: "a".repeat(1100) }), back }, /start is at most 1 KB of JSON/],
		[{ start, back: JSON.stringify({ type: "design", name: "ü".repeat(600) }) }, /back is at most 1 KB of JSON/],
	];
	for (const [params, why] of refused) {
		const res = await run(new URLSearchParams(params).toString());
		assert.equal(res.status, 400, JSON.stringify(params).slice(0, 80));
		assert.match(res.body.error, why);
	}

	// A dashboard widget keeps its events, and a bad one is refused when saved.
	const widget = {
		metric: "event_retention",
		start: { type: "design", name: "rt:start" },
		back: { type: "session_start" },
	};
	const save = (w: unknown) =>
		api<Refusal>("/games/A/dashboards/rt", { method: "PUT", body: { name: "Rt", layout: [w] } });
	assert.equal((await save(widget)).status, 200);
	const bad = await save({ ...widget, back: { type: "click" } });
	assert.equal(bad.status, 400);
	assert.match(bad.body.error, /A widget's back: event type must be one of/);
	await api("/games/A/dashboards/rt", { method: "DELETE" });
});

// --- hourly grain

test("grain=hour answers hourly buckets, and is refused with the reason when it can't be", async () => {
	const day = new Date().toISOString().slice(0, 10);
	const week = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
	const hourly = await api<{ grain: string; days: string[] }>(
		`/games/A/metrics/sessions?from=${week}&to=${day}&grain=hour`,
	);
	assert.equal(hourly.status, 200);
	assert.equal(hourly.body.grain, "hour");
	// Six whole days and today up to the current hour (the test may cross an hour).
	const todayHours = hourly.body.days.length - 6 * 24;
	assert.ok(todayHours >= 1 && todayHours <= new Date().getUTCHours() + 1, `${todayHours} hours of today`);
	assert.equal(
		(await api<{ grain: string }>(`/games/A/metrics/sessions?from=${week}&to=${day}&grain=day`)).body.grain,
		"day",
	);
	assert.equal((await api<{ grain: string }>(`/games/A/metrics/sessions?from=${week}&to=${day}`)).body.grain, "day");

	const long = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
	const tooLong = await api<Refusal>(`/games/A/metrics/sessions?from=${long}&to=${day}&grain=hour`);
	assert.equal(tooLong.status, 400);
	assert.match(tooLong.body.error, /at most 14 days/);
	const retention = await api<Refusal>(`/games/A/metrics/d1?from=${week}&to=${day}&grain=hour`);
	assert.equal(retention.status, 400);
	assert.match(retention.body.error, /can't be charted by the hour/);
	const other = await api<Refusal>(`/games/A/metrics/sessions?from=${week}&to=${day}&grain=week`);
	assert.equal(other.status, 400);
	assert.match(other.body.error, /grain must be day or hour/);
});

test("a dashboard widget split by a field saves the field's name, and only a plain name", async () => {
	const put = (field: unknown) =>
		api<Refusal>("/games/A/dashboards/by-field", {
			method: "PUT",
			body: { name: "By field", layout: [{ metric: "event_count", dim: "field", field }] },
		});
	assert.equal((await put("hero")).status, 200);
	for (const bad of ['a"b', "a b", 7, "x".repeat(65)]) assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
	const none = await api<Refusal>("/games/A/dashboards/by-field", {
		method: "PUT",
		body: { name: "By field", layout: [{ metric: "event_count", dim: "field" }] },
	});
	assert.equal(none.status, 400, "a field split with no field would fail on every view");
	assert.match(none.body.error, /field/);
	await api("/games/A/dashboards/by-field", { method: "DELETE" });
});

test("a widget keeps everything Explore can ask (grain, funnel, compared segments), and only what can run", async () => {
	const save = (layout: unknown[]) =>
		api<Refusal>("/games/A/dashboards/explored", { method: "PUT", body: { name: "Explored", layout } });
	const start = { type: "design", name: "rt:start" };
	const back = { type: "session_start" };
	const kept = [
		{ metric: "sessions", grain: "hour" },
		{ metric: "sessions", grain: "day" },
		{ metric: "custom_funnel", funnel: "shop", dim: "platform" },
		{ metric: "d1", segments: ["payers", "beat_level_6"] },
		{ metric: "event_retention", start, back },
		{ metric: "field_value_dist", field: "score", event: "round:*" },
	];
	assert.equal((await save(kept)).status, 200);
	const stored = await env.DB.prepare(
		"SELECT layout FROM dashboards WHERE project_id = 'A' AND id = 'explored'",
	).first<{
		layout: string;
	}>();
	assert.deepEqual(JSON.parse(stored?.layout ?? "null"), kept);

	const refused: [unknown, RegExp][] = [
		[{ metric: "sessions", grain: "week" }, /grain must be day or hour/],
		[{ metric: "custom_funnel", funnel: "no spaces" }, /funnel must be a saved funnel's id/],
		[{ metric: "custom_funnel", funnel: 7 }, /funnel must be a saved funnel's id/],
		[{ metric: "custom_funnel" }, /needs funnel/],
		[{ metric: "event_retention", start }, /needs start and back/],
		[{ metric: "field_value_dist" }, /needs field/],
		[{ metric: "d1", segments: "payers" }, /segments must be a list of up to 4 saved segments' ids/],
		[{ metric: "d1", segments: ["a", "b", "c", "d", "e"] }, /up to 4/],
		[{ metric: "d1", segments: ["a b"] }, /segments must be/],
		[{ metric: "d1", segments: ["a", "a"] }, /segments must be/],
		[{ metric: "event_retention", start: { type: "design", name: "a".repeat(1100) }, back }, /start is at most 1 KB/],
	];
	for (const [w, why] of refused) {
		const res = await save([w]);
		assert.equal(res.status, 400, JSON.stringify(w).slice(0, 80));
		assert.match(res.body.error, why);
	}
	await api("/games/A/dashboards/explored", { method: "DELETE" });
});

test("a widget comparing segments is told which of them were deleted, and saving it back keeps their ids", async () => {
	await api("/games/A/segments/cmp_one", { method: "PUT", body: { name: "One", def: LINUX } });
	const layout = [{ metric: "dau", segments: ["cmp_one", "cmp_gone"] }];
	await api("/games/A/dashboards/cmp", { method: "PUT", body: { name: "Cmp", layout } });
	const [w] = (await dashboards("A")).find((d) => d.id === "cmp")?.layout ?? [];
	assert.deepEqual(w.segments_deleted, ["cmp_gone"]);
	await api("/games/A/dashboards/cmp", { method: "PUT", body: { name: "Cmp", layout: [w] } });
	const stored = await env.DB.prepare("SELECT layout FROM dashboards WHERE project_id = 'A' AND id = 'cmp'").first<{
		layout: string;
	}>();
	assert.deepEqual(JSON.parse(stored?.layout ?? "null"), layout, "the flag is worked out on every read, not stored");
	await api("/games/A/segments/cmp_one", { method: "DELETE" });
	await api("/games/A/dashboards/cmp", { method: "DELETE" });
});

test("a custom funnel widget whose funnel was deleted is told so, and saving it back keeps the funnel's id", async () => {
	await api("/games/A/funnels/fn_kept", { method: "PUT", body: { name: "Kept", def: OPEN_BUY } });
	const layout = [
		{ metric: "custom_funnel", funnel: "fn_kept" },
		{ metric: "custom_funnel", funnel: "fn_gone" },
	];
	await api("/games/A/dashboards/fns", { method: "PUT", body: { name: "Fns", layout } });
	const read = (await dashboards("A")).find((d) => d.id === "fns")?.layout ?? [];
	assert.deepEqual(
		read.map((w) => w.funnel_deleted ?? false),
		[false, true],
	);
	await api("/games/A/dashboards/fns", { method: "PUT", body: { name: "Fns", layout: read } });
	const stored = await env.DB.prepare("SELECT layout FROM dashboards WHERE project_id = 'A' AND id = 'fns'").first<{
		layout: string;
	}>();
	assert.deepEqual(JSON.parse(stored?.layout ?? "null"), layout, "the flag is worked out on every read, not stored");
	await api("/games/A/funnels/fn_kept", { method: "DELETE" });
	await api("/games/A/dashboards/fns", { method: "DELETE" });
});

test("a widget stores only what it can use: clean events, a known metric, and compared segments only on one line", async () => {
	const save = (layout: unknown[]) =>
		api<Refusal>("/games/A/dashboards/clean", { method: "PUT", body: { name: "Clean", layout } });
	const w = {
		metric: "event_retention",
		start: { type: "design", name: "rt:start", note: "x".repeat(500) },
		back: { type: "session_start", extra: true },
	};
	assert.equal((await save([w])).status, 200);
	const stored = await env.DB.prepare("SELECT layout FROM dashboards WHERE project_id = 'A' AND id = 'clean'").first<{
		layout: string;
	}>();
	assert.deepEqual(JSON.parse(stored?.layout ?? "null"), [
		{ metric: "event_retention", start: { type: "design", name: "rt:start" }, back: { type: "session_start" } },
	]);
	const refused: [unknown, RegExp][] = [
		[{ metric: "constructor" }, /known metric/],
		[{ metric: "__proto__" }, /known metric/],
		[{ metric: "d1", dim: "platform", segments: ["a", "b"] }, /segments.*one line/],
		[{ metric: "top_events", segments: ["a", "b"] }, /segments.*one line/],
		[{ metric: "d1", segment: "a", segments: ["b", "c"] }, /segment or segments/],
		// A breakdown the metric doesn't take would throw while the dashboard draws, in every game a template reaches.
		[{ metric: "dau", dim: "constructor" }, /Daily players.*split by platform, runtime, version, country or source/],
		[{ metric: "dau", dim: "item" }, /split by platform, runtime, version, country or source/],
		[{ metric: "d1", dim: 3 }, /split by/],
		[{ metric: "dau", title: { text: "x" } }, /title must be text/],
		[{ metric: "dau", title: 3 }, /title must be text/],
		[{ metric: "event_count", event: "e".repeat(201) }, /event must be an event name of up to 200 characters/],
		[{ metric: "event_count", event: ["shop:*"] }, /event must be an event name of up to 200 characters/],
	];
	for (const [bad, why] of refused) {
		const res = await save([bad]);
		assert.equal(res.status, 400, JSON.stringify(bad));
		assert.match(res.body.error, why);
	}
	await api("/games/A/dashboards/clean", { method: "DELETE" });
});

// --- error groups

type Group = {
	id: string;
	message: string;
	events: number;
	status: string;
	regressed: boolean;
	note: string | null;
};
const STACK = "at spawn (game.js:1:2)";
const newGame = async (name: string) => (await api<Created>("/games", { method: "POST", body: { name } })).body;
// One error event from a version, on a game's key (the same stack, so one group).
const crash = (key: string, version: string, install: string, detail = STACK, platform = "windows") =>
	post(
		batch(
			{ key, install, session: `session-${install}`, version, platform },
			{ type: "error", name: `Boss ${version} crashed`, status: undefined, detail, ts: Date.now() },
		),
	);
const groupsOf = async (game: string, qs = "") =>
	(await api<{ groups: Group[] }>(`/games/${game}/errors${qs}`)).body.groups;
const setStatus = (game: string, id: string, body: unknown) =>
	api<{ error?: string; group: Group }>(`/games/${game}/errors/${id}`, { method: "PATCH", body });
// Server time moves on between a resolve and the next event.
const later = () => new Promise((r) => setTimeout(r, 15));

test("resolving then seeing the error in a new version marks it regressed", async () => {
	const g = await newGame("Regressions");
	await crash(g.key, "1.0.0", "install-1");
	await crash(g.key, "1.0.1", "install-1");
	const [group] = await groupsOf(g.id);
	assert.equal(group.status, "open");
	assert.equal(group.events, 2);
	await later();
	const resolved = await setStatus(g.id, group.id, { status: "resolved", note: "  fixed in 1.0.1  " });
	assert.equal(resolved.status, 200);
	assert.equal((await groupsOf(g.id))[0].regressed, false);
	await later();
	await crash(g.key, "1.0.2", "install-2");
	const [now] = await groupsOf(g.id);
	assert.equal(now.status, "resolved");
	assert.equal(now.regressed, true);
	assert.equal(now.note, "fixed in 1.0.1");
	assert.deepEqual(
		(await groupsOf(g.id, "?regressed=1")).map((x) => x.id),
		[group.id],
	);
	assert.equal((await groupsOf(g.id, "?status=open")).length, 0);
	// resolving again takes the new version in; reopening goes back to open
	await later();
	await setStatus(g.id, group.id, { status: "resolved", again: true });
	assert.equal((await groupsOf(g.id))[0].regressed, false);
	assert.equal((await setStatus(g.id, group.id, { status: "reopen" })).body.group.status, "open");
});

test("seen again in an old version stays resolved", async () => {
	const g = await newGame("Old versions");
	await crash(g.key, "2.0.0", "install-1");
	await crash(g.key, "2.0.1", "install-1");
	const [group] = await groupsOf(g.id);
	await later();
	await setStatus(g.id, group.id, { status: "resolved" });
	await later();
	await crash(g.key, "2.0.0", "install-2");
	const [after] = await groupsOf(g.id);
	assert.equal(after.events, 3);
	assert.equal(after.status, "resolved");
	assert.equal(after.regressed, false);
});

test("regressed groups list first, and a status change is validated, trimmed, audited and kept per game", async () => {
	const g = await newGame("Statuses");
	const other = await newGame("Other game");
	await crash(g.key, "3.0.0", "install-1", "at first (a.js:1:1)");
	await crash(g.key, "3.0.0", "install-1", "at second (b.js:2:2)");
	await crash(g.key, "3.0.0", "install-2", "at second (b.js:2:2)");
	await crash(other.key, "3.0.0", "install-1", "at third (c.js:3:3)");
	const [big, small] = await groupsOf(g.id);
	assert.equal(big.events, 2, "the group with more events is first");
	const [theirs] = await groupsOf(other.id);
	await later();
	await setStatus(g.id, small.id, { status: "resolved" });
	await later();
	await crash(g.key, "3.0.1", "install-3", "at first (a.js:1:1)");
	assert.deepEqual(
		(await groupsOf(g.id)).map((x) => [x.id, x.regressed]),
		[
			[small.id, true],
			[big.id, false],
		],
		"the regressed group first",
	);

	assert.equal((await setStatus(g.id, big.id, { status: "fixed" })).status, 400);
	assert.equal((await setStatus(g.id, big.id, { status: "regressed" })).status, 400);
	assert.equal((await setStatus(g.id, big.id, {})).status, 400);
	assert.equal((await setStatus(g.id, big.id, { status: "ignored", note: 5 })).status, 400);
	for (const bad of [
		"placeholder",
		"ZZZZZZZZZZZZZZZZ",
		"0123456789abcde",
		"%27%20OR%201=1",
		"constructor",
		"__proto__",
	]) {
		assert.equal((await setStatus(g.id, bad, { status: "open" })).status, 404, bad);
		assert.equal((await api(`/games/${g.id}/errors/${bad}`)).status, 404, bad);
	}
	assert.equal((await setStatus(g.id, "0123456789abcdef", { status: "open" })).status, 404, "no such group");
	// another game's group is not this game's to read or change
	assert.equal((await setStatus(g.id, theirs.id, { status: "ignored" })).status, 404);
	assert.equal((await api(`/games/${g.id}/errors/${theirs.id}`)).status, 404);
	assert.equal((await groupsOf(other.id))[0].status, "open");

	const long = await setStatus(g.id, big.id, { status: "ignored", note: `${"x".repeat(900)}  ` });
	assert.equal(long.status, 200);
	assert.equal(long.body.group.note?.length, 500);
	const detail = await api<{ group: Group; stacks: { detail: string }[] }>(`/games/${g.id}/errors/${big.id}`);
	assert.equal(detail.body.group.status, "ignored");
	assert.equal(detail.body.stacks[0].detail, "at second (b.js:2:2)");
	const trail = await api<{ entries: { action: string; target: string; game: string }[] }>(`/audit?game=${g.id}`);
	assert.ok(trail.body.entries.some((e) => e.action === "error.status" && e.target === big.id));
	await setStatus(g.id, big.id, { status: "reopen", note: "" });
	assert.equal((await groupsOf(g.id)).find((x) => x.id === big.id)?.note, null);
});

test("every version seen before resolving counts, however many there were", async () => {
	const g = await newGame("Many versions");
	for (let i = 0; i < 25; i++) await crash(g.key, `1.0.${i}`, `install-${i}`);
	const [group] = await groupsOf(g.id);
	await later();
	await setStatus(g.id, group.id, { status: "resolved" });
	await later();
	await crash(g.key, "1.0.0", "install-late");
	assert.equal((await groupsOf(g.id))[0].regressed, false, "1.0.0 was seen before, though not among the 20 newest");
	await crash(g.key, "9.0.0", "install-late");
	assert.equal((await groupsOf(g.id))[0].regressed, true);
});

test("a regression shows under any filter, and a note change can't erase it", async () => {
	const g = await newGame("Filtered regressions");
	await crash(g.key, "1.0.0", "install-1", STACK, "ios");
	const [group] = await groupsOf(g.id);
	await later();
	await setStatus(g.id, group.id, { status: "resolved" });
	await later();
	await crash(g.key, "2.0.0", "install-2", STACK, "android");
	for (const qs of ["", "?platform=ios", "?version=1.0.0", "?text=nothing-like-it"]) {
		const [seen] = await groupsOf(g.id, qs);
		// a filter that leaves the group out of the list leaves no row to flag; the others all flag it
		if (seen) assert.equal(seen.regressed, true, qs);
	}
	assert.equal((await groupsOf(g.id, "?platform=ios&regressed=1")).length, 1, "the ios page still lists it");
	// same status again: only the note changes
	await setStatus(g.id, group.id, { status: "resolved", note: "looking" });
	const [kept] = await groupsOf(g.id);
	assert.equal(kept.regressed, true);
	assert.equal(kept.note, "looking");
	assert.equal((await setStatus(g.id, group.id, { status: "open", again: true })).status, 400);
	assert.equal((await setStatus(g.id, group.id, { status: "resolved", again: "yes" })).status, 400);
	await later();
	await setStatus(g.id, group.id, { status: "resolved", again: true });
	assert.equal((await groupsOf(g.id))[0].regressed, false, "resolving again takes the new version in");
	assert.equal((await api(`/games/${g.id}/errors?regressed=maybe`)).status, 400, "refused, not read as all");
});

test("status and regressed filters find groups past the 100 busiest", async () => {
	const g = await newGame("Busy game");
	const row = (fp: string, version: string, ts: number): EventRow => ({
		install_id: "install-1",
		session_id: "session-1",
		platform: "windows",
		runtime: "browser",
		version,
		type: "error",
		name: `Group ${fp}`,
		status: "error",
		value: null,
		item: null,
		currency: null,
		fields: null,
		detail: null,
		fp,
		country: null,
		ts,
		day: new Date(ts).toISOString().slice(0, 10),
	});
	const t = Date.now() - 3600000;
	const quiet = "ffffffffffffffff";
	const busy = Array.from({ length: 101 }, (_, i) => i.toString(16).padStart(16, "0"));
	await append(env.DB, g.id, [
		row(quiet, "1.0.0", t),
		...busy.flatMap((fp) => [0, 1, 2].map((k) => row(fp, "1.0.0", t + k))),
	]);
	assert.equal(
		(await groupsOf(g.id)).some((x) => x.id === quiet),
		false,
		"past the cap while it has no status",
	);
	await setStatus(g.id, quiet, { status: "resolved" });
	await setStatus(g.id, busy[0], { status: "ignored" });
	await later();
	await append(env.DB, g.id, [row(quiet, "2.0.0", Date.now())]);
	assert.deepEqual(
		(await groupsOf(g.id, "?regressed=1")).map((x) => x.id),
		[quiet],
	);
	assert.deepEqual(
		(await groupsOf(g.id, "?status=resolved")).map((x) => x.id),
		[quiet],
	);
	assert.deepEqual(
		(await groupsOf(g.id, "?status=ignored")).map((x) => x.id),
		[busy[0]],
	);
	const open = await groupsOf(g.id, "?status=open");
	assert.equal(open.length, 100);
	assert.ok(open.every((x) => x.status === "open"));
	assert.equal((await groupsOf(g.id))[0].id, quiet, "regressed first in the whole list too");
	const asked = await call<{ errors: { fingerprint: string }[] }>("search_errors", { game: g.id, regressed: true });
	assert.deepEqual(
		asked.structuredContent.errors.map((e) => e.fingerprint),
		[quiet],
	);
	const resolved = await call<{ errors: { fingerprint: string }[] }>("search_errors", {
		game: g.id,
		status: "resolved",
	});
	assert.deepEqual(
		resolved.structuredContent.errors.map((e) => e.fingerprint),
		[quiet],
	);
});

test("two games with one fingerprint keep their own statuses", async () => {
	const a = await newGame("Same bug A");
	const b = await newGame("Same bug B");
	await crash(a.key, "1.0.0", "install-1");
	await crash(b.key, "1.0.0", "install-1");
	const [ga] = await groupsOf(a.id);
	const [gb] = await groupsOf(b.id);
	assert.equal(ga.id, gb.id);
	await setStatus(a.id, ga.id, { status: "resolved" });
	assert.equal((await groupsOf(b.id))[0].status, "open");
});

// --- share links and dashboard templates

type ShareLink = { id: string; link: string; expires_at: number | null };
type ShareRow = { id: string; dashboard: string; created_by: string; created_at: number; expires_at: number | null };
const SHARE = "x-maywind-share";
// Saves a dashboard in a game and shares it; the token is the part of the link after #/s/.
async function shared(game: string, dashboard: string, layout: unknown[], expires_days?: number) {
	assert.equal(
		(await api(`/games/${game}/dashboards/${dashboard}`, { method: "PUT", body: { name: dashboard, layout } })).status,
		200,
	);
	const made = await api<ShareLink & Refusal>(`/games/${game}/shares`, {
		method: "POST",
		body: { dashboard, ...(expires_days === undefined ? {} : { expires_days }) },
	});
	assert.equal(made.status, 201, made.body.error);
	const token = made.body.link.split("#/s/")[1];
	return { ...made.body, token };
}
// Share requests are limited per address (SHARE_REQUESTS): each call here comes from an address of its own, so the
// tests' many calls aren't counted together. The limit has its own test, which names its address.
let shareCaller = 0;
const asShare = <T = unknown>(
	token: string,
	path: string,
	init: { method?: string; body?: unknown; from?: string } = {},
) =>
	api<T & Refusal>(path, {
		...init,
		token: null,
		headers: { [SHARE]: token, "cf-connecting-ip": init.from ?? `2001:db8:5:${(++shareCaller).toString(16)}::1` },
	});
const hashOf = async (text: string) =>
	Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex");

test("a share link reads only its dashboard's metrics", async () => {
	const s = await shared("A", "share_read", [{ metric: "dau" }, { metric: "revenue", dim: "platform" }]);
	assert.match(s.link, /^http:\/\/x\/#\/s\/mws_[0-9a-f]{64}$/, "32 random bytes, in the address's hash");
	assert.equal(s.expires_at, null);
	// Stored only as its hash, as API tokens are.
	const row = await env.DB.prepare("SELECT * FROM shares WHERE id = ?").bind(s.id).first<Record<string, unknown>>();
	assert.ok(row);
	assert.equal(row.token_hash, await hashOf(s.token));
	assert.ok(!Object.values(row).includes(s.token), "the token itself is not stored");

	assert.equal((await asShare(s.token, "/games/A/metrics/dau")).status, 200);
	const filtered = `from=${day()}&to=${day()}&platform=windows&runtime=browser&version=1.0.0&country=PL`;
	assert.equal((await asShare(s.token, `/games/A/metrics/dau?${filtered}`)).status, 200, "the filter bar is free");
	assert.equal((await asShare(s.token, "/games/A/metrics/revenue?dim=platform")).status, 200);
	const other = await asShare(s.token, "/games/A/metrics/new_installs");
	assert.equal(other.status, 403);
	assert.match(other.body.error, /share link/i);
	assert.equal((await asShare(s.token, "/games/A/metrics/revenue")).status, 403, "the widget is split by platform");
	assert.equal((await asShare(s.token, "/games/A/metrics/dau?dim=version")).status, 403);
	assert.equal((await asShare(s.token, "/games/A/metrics/dau?grain=hour")).status, 403);
	assert.equal((await asShare(s.token, "/games/B/metrics/dau")).status, 404, "another game is not there");
});

test("a share link asks only what one of its widgets asks: no other segment, funnel, field or inline segment", async () => {
	for (const id of ["sh_payers", "sh_other"])
		await api(`/games/A/segments/${id}`, { method: "PUT", body: { name: id, def: LINUX } });
	for (const id of ["sh_shop", "sh_shop2"])
		await api(`/games/A/funnels/${id}`, { method: "PUT", body: { name: id, def: OPEN_BUY } });
	const start = { type: "design", name: "fn:open" };
	const back = { type: "session_start" };
	const s = await shared("A", "share_params", [
		{ metric: "dau", segment: "sh_payers" },
		{ metric: "custom_funnel", funnel: "sh_shop" },
		{ metric: "field_value_dist", field: "score", event: "fn:*" },
		{ metric: "new_installs", segments: ["sh_payers", "sh_other"] },
		{ metric: "event_retention", start, back },
	]);
	const get = (q: string) => asShare(s.token, `/games/A/metrics/${q}`);
	const json = (m: unknown) => encodeURIComponent(JSON.stringify(m));
	const ok = [
		"dau?segment=sh_payers",
		"custom_funnel?funnel=sh_shop",
		"field_value_dist?field=score&event=fn%3A*",
		"new_installs?segment=sh_payers",
		"new_installs?segment=sh_other",
		`event_retention?start=${json(start)}&back=${json(back)}`,
	];
	for (const q of ok) assert.equal((await get(q)).status, 200, q);
	const refused = [
		"dau", // the widget is narrowed to a segment
		"dau?segment=sh_other", // another saved segment
		`dau?segment=sh_payers&seg=${json(LINUX)}`, // an inline segment, always
		`dau?seg=${json(LINUX)}`,
		"dau?segment=sh_payers&dim=platform", // the widget's metric with another breakdown
		"custom_funnel?funnel=sh_shop2", // another funnel
		"field_value_dist?field=level&event=fn%3A*", // another field
		"field_value_dist?field=score", // another event
		"new_installs", // a comparison asks once per segment
		"new_installs?segment=sh_payers&segments=sh_payers",
		`event_retention?start=${json(back)}&back=${json(back)}`,
		"dau?segment=sh_payers&segment=sh_other", // one value per parameter
	];
	for (const q of refused) assert.equal((await get(q)).status, 403, q);
	// A widget whose segment was deleted shows all installs, as the dashboard does.
	await api("/games/A/segments/sh_payers", { method: "DELETE" });
	assert.equal((await get("dau")).status, 200);
	assert.equal((await get("dau?segment=sh_payers")).status, 403);
	assert.equal((await get("new_installs?segment=sh_other")).status, 200);
	// A funnel chart whose funnel is gone asks for nothing.
	await api("/games/A/funnels/sh_shop", { method: "DELETE" });
	assert.equal((await get("custom_funnel?funnel=sh_shop")).status, 403);
	await api("/games/A/segments/sh_other", { method: "DELETE" });
	await api("/games/A/funnels/sh_shop2", { method: "DELETE" });
});

test(`a share link takes ${SHARE_REQUESTS.limit} requests a minute from one address, then 429`, async () => {
	const s = await shared("A", "share_limited", [{ metric: "dau" }]);
	assert.equal((await asShare(s.token, "/games/A/metrics/dau", { from: "198.51.100.60" })).status, 200);
	// The limit counts before the token is looked up, so the burst uses a made-up token (answered without a metric
	// query) and runs in parallel: the whole limit lands in one window of the limiter. A burst that straddled the turn
	// of a minute is tried once more from a fresh address.
	let from = "";
	for (const attempt of ["198.51.100.61", "198.51.100.63"]) {
		from = attempt;
		const minute = Math.floor(Date.now() / 60_000);
		const burst = await Promise.all(
			Array.from({ length: SHARE_REQUESTS.limit }, () => asShare("mws_nope", "/games/A/metrics/dau", { from })),
		);
		assert.ok(
			burst.every((r) => r.status !== 429),
			"no request within the limit is refused",
		);
		if (Math.floor(Date.now() / 60_000) === minute) break;
	}
	const refused = await asShare(s.token, "/games/A/metrics/dau", { from });
	assert.deepEqual(
		[refused.status, refused.body.error],
		[429, "Too many requests for shared dashboards from this address. Wait a minute and try again."],
	);
	// Before the token is even looked up: a made-up token is refused the same way.
	assert.equal((await asShare("mws_nope", "/games/A/metrics/dau", { from })).status, 429);
	// Another address has its own count.
	assert.equal((await asShare(s.token, "/games/A/metrics/dau", { from: "198.51.100.62" })).status, 200);
});

test("revoked or expired share gives 404", async () => {
	const s = await shared("A", "share_revoke", [{ metric: "dau" }], 30);
	assert.ok(s.expires_at && Math.abs(s.expires_at - (Date.now() + 30 * 86400000)) < 60000);
	assert.equal((await asShare(s.token, "/games/A/dashboards")).status, 200);
	const listed = await api<{ shares: ShareRow[] }>("/games/A/shares");
	const mine = listed.body.shares.find((x) => x.id === s.id);
	assert.ok(mine);
	assert.equal(mine.dashboard, "share_revoke");
	assert.deepEqual(Object.keys(mine).sort(), ["created_at", "created_by", "dashboard", "expires_at", "id"]);
	assert.equal(mine.created_by, "admin_token");
	assert.ok(!JSON.stringify(listed.body).includes(s.token), "the list has no token");
	assert.equal((await api(`/games/B/shares/${s.id}`, { method: "DELETE" })).status, 404, "another game's link");
	assert.equal((await api(`/games/A/shares/${s.id}`, { method: "DELETE" })).status, 200);
	const gone = await asShare(s.token, "/games/A/metrics/dau");
	assert.equal(gone.status, 404);
	assert.match(gone.body.error, /revoked|expired|deleted/);
	assert.equal((await asShare(s.token, "/me")).status, 404);
	assert.ok(!(await api<{ shares: ShareRow[] }>("/games/A/shares")).body.shares.some((x) => x.id === s.id));
	assert.equal((await api(`/games/A/shares/${s.id}`, { method: "DELETE" })).status, 404, "revoked once");

	const old = await shared("A", "share_expire", [{ metric: "dau" }], 1);
	assert.equal((await asShare(old.token, "/me")).status, 200);
	await env.DB.prepare("UPDATE shares SET expires_at = ? WHERE id = ?")
		.bind(Date.now() - 1, old.id)
		.run();
	assert.equal((await asShare(old.token, "/me")).status, 404);
	assert.ok(
		!(await api<{ shares: ShareRow[] }>("/games/A/shares")).body.shares.some((x) => x.id === old.id),
		"an expired link is not listed as live",
	);
	assert.equal((await asShare(`mws_${"0".repeat(64)}`, "/me")).status, 404, "an unknown link");
	assert.equal((await asShare("", "/me")).status, 404);

	for (const expires_days of [0, 366, 1.5, "7", -1])
		assert.equal(
			(await api("/games/A/shares", { method: "POST", body: { dashboard: "share_expire", expires_days } })).status,
			400,
			String(expires_days),
		);
	assert.equal(
		(await api("/games/A/shares", { method: "POST", body: { dashboard: "share_expire", expires_days: 365 } })).status,
		201,
	);
	assert.equal(
		(await api("/games/A/shares", { method: "POST", body: { dashboard: "engagement" } })).status,
		404,
		"a dashboard this game hasn't saved",
	);
	assert.equal((await api("/games/B/shares", { method: "POST", body: { dashboard: "share_expire" } })).status, 404);
	// Checking the dashboard and writing the link are one statement, so a dashboard deleted in between can't be shared.
	for (const [dashboard, status] of [
		["share_expire", 201],
		["share_missing", 404],
	] as const) {
		const counted = countingStatements();
		const res = await handle(
			new Request("http://x/api/games/A/shares", {
				method: "POST",
				headers: { authorization: "Bearer s3cret" },
				body: JSON.stringify({ dashboard }),
			}),
			counted.env,
		);
		assert.equal(res.status, status, dashboard);
		const touching = counted.sql.filter((s) => /\bdashboards\b/.test(s) && !/\baudit\b/.test(s));
		assert.equal(touching.length, 1, touching.join("\n"));
		assert.match(touching[0], /INSERT INTO shares[\s\S]*WHERE EXISTS/);
	}
	const missing = await env.DB.prepare("SELECT COUNT(*) AS n FROM shares WHERE dashboard = 'share_missing'").first<{
		n: number;
	}>();
	assert.equal(missing?.n, 0, "nothing written for a dashboard that isn't there");

	// Creating and revoking are audited, and the audit keeps no token.
	const actions = (
		await env.DB.prepare("SELECT action, game, detail FROM audit WHERE target = ? ORDER BY id")
			.bind(s.id)
			.all<{ action: string; game: string; detail: string | null }>()
	).results;
	assert.deepEqual(
		actions.map((a) => [a.action, a.game]),
		[
			["share.create", "A"],
			["share.revoke", "A"],
		],
	);
	assert.ok(!actions.some((a) => a.detail?.includes(s.token)));
});

test("a deleted dashboard ends its share", async () => {
	const s = await shared("A", "share_delete", [{ metric: "dau" }]);
	assert.equal((await asShare(s.token, "/games/A/metrics/dau")).status, 200);
	assert.equal((await api("/games/A/dashboards/share_delete", { method: "DELETE" })).status, 200);
	assert.equal((await asShare(s.token, "/games/A/metrics/dau")).status, 404);
	// A dashboard saved again under the same id doesn't bring the link back.
	await api("/games/A/dashboards/share_delete", {
		method: "PUT",
		body: { name: "again", layout: [{ metric: "dau" }] },
	});
	assert.equal((await asShare(s.token, "/games/A/dashboards")).status, 404);
});

test("a share link sees its game's name, its own dashboard and nothing else", async () => {
	await api("/games/A/dashboards/share_other", {
		method: "PUT",
		body: { name: "Private", layout: [{ metric: "dau" }] },
	});
	const s = await shared("A", "share_scope", [{ metric: "dau" }]);
	const me = await asShare<Record<string, unknown>>(s.token, "/me");
	assert.equal(me.status, 200);
	assert.deepEqual(me.body, { ok: true, kind: "share", name: "Share link", role: "viewer", games: ["A"] });
	const game = await asShare<Record<string, unknown>>(s.token, "/games/A");
	assert.equal(game.status, 200);
	assert.deepEqual(Object.keys(game.body).sort(), ["id", "meta", "name"]);
	assert.equal(game.body.name, "Game A");
	// Its platforms, and the currency its money is shown in (the reporting currency, when one is set).
	assert.deepEqual(Object.keys(game.body.meta as object).sort(), ["money", "platforms", "reporting"]);
	assert.ok(!JSON.stringify(game.body).includes("pk_a"), "never the ingest key");
	const boards = await asShare<{ dashboards: Dashboard[] }>(s.token, "/games/A/dashboards");
	assert.deepEqual(
		boards.body.dashboards.map((d) => d.id),
		["share_scope"],
	);
	assert.deepEqual(Object.keys(boards.body), ["dashboards"], "not the ids of the game's other dashboards");
	for (const path of [
		"/games",
		"/games/A/segments",
		"/games/A/funnels",
		"/games/A/errors",
		"/games/A/segment-count?segment=x",
		"/games/A/summary",
		"/games/A/live",
		"/games/A/health",
		"/games/A/config",
		"/games/A/experiments",
		"/games/A/shares",
		"/audit",
		"/users",
		"/tokens",
		"/templates",
	])
		assert.equal((await asShare(s.token, path)).status, 403, path);
	for (const [method, path] of [
		["PUT", "/games/A/dashboards/share_scope"],
		["DELETE", "/games/A/dashboards/share_scope"],
		["PUT", "/games/A/dashboards"],
		["POST", "/games/A/shares"],
		["POST", "/tokens"],
		["PUT", "/templates/t"],
	])
		assert.equal((await asShare(s.token, path, { method, body: { dashboard: "share_scope" } })).status, 403, path);
	// The admin token sent along changes nothing: the share header decides.
	assert.equal((await api("/games", { headers: { [SHARE]: s.token } })).status, 403);
});

test("a share token is not an API token, and /mcp doesn't take the share header", async () => {
	const s = await shared("A", "share_mcp", [{ metric: "dau" }]);
	assert.equal((await api("/me", { token: s.token })).status, 401);
	const rpc = await send("/mcp", {
		method: "POST",
		headers: { "content-type": "application/json", accept: "application/json, text/event-stream", [SHARE]: s.token },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
	});
	assert.equal(rpc.status, 401);
});

test("only a signed-in member or the admin token makes a share link, and it lives while its maker could make it", async () => {
	await account("share-maker");
	const set = (sql: string) => env.DB.prepare(`UPDATE users SET ${sql} WHERE id = 'share-maker'`).run();
	await set("role = 'editor'");
	const cookie = `__Host-mw_session=${await userSession(env, "share-maker", 0)}`;
	await api("/games/A/dashboards/share_maker", { method: "PUT", body: { name: "Maker", layout: [{ metric: "dau" }] } });
	const made = await api<ShareLink & Refusal>("/games/A/shares", {
		method: "POST",
		token: null,
		headers: { cookie },
		body: { dashboard: "share_maker" },
	});
	assert.equal(made.status, 201, made.body.error);
	const token = made.body.link.split("#/s/")[1];
	const row = await env.DB.prepare("SELECT created_by FROM shares WHERE id = ?")
		.bind(made.body.id)
		.first<{ created_by: string }>();
	assert.equal(row?.created_by, "user:share-maker", "a member, told apart from the admin token");
	const status = async () => (await asShare(token, "/me")).status;
	assert.equal(await status(), 200);
	for (const [change, back] of [
		["disabled_at = 1", "disabled_at = NULL"],
		["role = 'viewer'", "role = 'editor'"],
		["games = '[\"B\"]'", "games = '[\"A\"]'"],
	]) {
		await set(change);
		assert.equal(await status(), 404, change);
		await set(back);
		assert.equal(await status(), 200, back);
	}
	await env.DB.prepare("DELETE FROM users WHERE id = 'share-maker'").run();
	assert.equal(await status(), 404, "a deleted maker");

	// An API token, even one that writes, never makes a link: a link would outlive and exceed it.
	const writer = "mw_share_writer_secret";
	await env.DB.prepare(
		"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES ('share_writer', ?, 'w', 'admin', '*', 1, 0)",
	)
		.bind(await hashOf(writer))
		.run();
	const refused = await api<Refusal>("/games/A/shares", {
		method: "POST",
		token: writer,
		body: { dashboard: "share_maker" },
	});
	assert.equal(refused.status, 403);
	assert.equal(refused.body.error, "Create share links while signed in.");
	assert.equal((await api("/games/A/shares", { token: writer })).status, 200, "it may still list them");

	// The admin token's links live while the deployment has an admin token.
	const s = await shared("A", "share_admin", [{ metric: "dau" }]);
	assert.equal(
		(await env.DB.prepare("SELECT created_by FROM shares WHERE id = ?").bind(s.id).first<{ created_by: string }>())
			?.created_by,
		"admin_token",
	);
	assert.equal((await asShare(s.token, "/me")).status, 200);
	const saved = env.ADMIN_TOKEN;
	env.ADMIN_TOKEN = "";
	try {
		assert.equal((await asShare(s.token, "/me")).status, 404);
	} finally {
		env.ADMIN_TOKEN = saved;
	}
});

test("a template saved in game A creates the same layout in game B", async () => {
	await api("/games/A/segments/tpl_seg", { method: "PUT", body: { name: "Only in A", def: LINUX } });
	await api("/games/A/funnels/tpl_fn", { method: "PUT", body: { name: "Only in A", def: OPEN_BUY } });
	const layout = [
		{ metric: "dau", w: 6, segment: "tpl_seg" },
		{ metric: "custom_funnel", funnel: "tpl_fn", w: 12 },
		{ metric: "revenue", dim: "platform", viz: "table" },
	];
	const saved = await api("/templates/tpl_one", { method: "PUT", body: { name: "Launch week", layout } });
	assert.equal(saved.status, 200);
	const list = await api<{ templates: { id: string; name: string; layout: unknown[] }[] }>("/templates");
	const t = list.body.templates.find((x) => x.id === "tpl_one");
	assert.ok(t);
	assert.equal(t.name, "Launch week");
	assert.deepEqual(t.layout, layout);
	// Applied to B: the same charts; the segment and funnel B doesn't have show as deleted, never an error.
	const applied = await api("/games/B/dashboards/from_tpl", {
		method: "PUT",
		body: { name: t.name, layout: t.layout },
	});
	assert.equal(applied.status, 200);
	const inB = (await dashboards("B")).find((d) => d.id === "from_tpl");
	assert.ok(inB);
	assert.deepEqual(inB.layout, [
		{ ...layout[0], segment_deleted: true },
		{ ...layout[1], funnel_deleted: true },
		layout[2],
	]);
	await api("/games/A/dashboards/from_tpl", { method: "PUT", body: { name: t.name, layout: t.layout } });
	assert.deepEqual(
		(await dashboards("A")).find((d) => d.id === "from_tpl")?.layout,
		layout,
		"in its own game nothing is missing",
	);

	const bad = await api("/templates/tpl_bad", { method: "PUT", body: { name: "Bad", layout: [{ metric: "nope" }] } });
	assert.equal(bad.status, 400);
	// Templates belong to every game: only an owner, or an admin with every game, changes them.
	const tokenFor = async (id: string, role: string, games: string) => {
		const token = `mw_${id}_secret`;
		await env.DB.prepare(
			"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES (?, ?, ?, ?, ?, 1, 0)",
		)
			.bind(id, await hashOf(token), id, role, games)
			.run();
		return token;
	};
	const put = (token: string) => api("/templates/tpl_one", { method: "PUT", token, body: { name: "Mine", layout } });
	assert.equal((await put(await tokenFor("tpl_editor", "editor", "*"))).status, 403);
	assert.equal((await put(await tokenFor("tpl_admin_a", "admin", '["A"]'))).status, 403);
	assert.equal((await put(await tokenFor("tpl_admin", "admin", "*"))).status, 200);
	const viewer = await tokenFor("tpl_viewer", "viewer", '["A"]');
	assert.equal((await api("/templates", { token: viewer })).status, 403, "a viewer doesn't read other games' names");
	assert.equal((await api("/templates", { token: await tokenFor("tpl_editor_a", "editor", '["A"]') })).status, 200);
	assert.equal((await api("/templates/tpl_one", { method: "DELETE", token: viewer })).status, 403);
	assert.equal((await api("/templates/tpl_one", { method: "DELETE" })).status, 200);
	assert.ok(!(await api<{ templates: { id: string }[] }>("/templates")).body.templates.some((x) => x.id === "tpl_one"));
	// A template that isn't there is not found, and nothing is audited for it.
	const again = await api<Refusal>("/templates/tpl_one", { method: "DELETE" });
	assert.deepEqual([again.status, again.body.error], [404, "No template with that id."]);
	const audited = (
		await env.DB.prepare("SELECT action FROM audit WHERE target = 'tpl_one' ORDER BY id").all<{ action: string }>()
	).results.map((a) => a.action);
	assert.deepEqual(audited, ["template.save", "template.save", "template.delete"]);
});

test("a portfolio row is one game's figures for the period and the one before, each currency its own", async () => {
	const t1 = Date.now(),
		t0 = Math.max(t1 - 4000, t1 - (t1 % 86400000)); // both today (UTC)
	const money = async (name: string, currency: string, value: number) => {
		const { id, key } = (await api<Created>("/games", { method: "POST", body: { name } })).body;
		await post(
			batch({
				key,
				install: `install-${id}`,
				session: `session-${id}`,
				events: [
					{ type: "session_start", ts: t0 },
					{ type: "business", name: "pack", value, currency, ts: t0 },
				],
			}),
		);
		return id;
	};
	const usd = await money("Portfolio USD", "USD", 2.5);
	const eur = await money("Portfolio EUR", "EUR", 4);
	type Figures = Record<string, number | null>;
	type Row = {
		id: string;
		name: string;
		days: number;
		from: string;
		to: string;
		currency: string;
		current: Figures;
		previous: Figures;
	};
	const row = await api<Row>(`/games/${usd}/portfolio?days=30`);
	assert.equal(row.status, 200);
	assert.deepEqual(
		[row.body.id, row.body.name, row.body.days, row.body.currency, row.body.current.revenue, row.body.previous.revenue],
		[usd, "Portfolio USD", 30, "USD", 2.5, 0],
	);
	assert.deepEqual(Object.keys(row.body.current).sort(), [
		"d1",
		"d7",
		"dau",
		"error_free_sessions",
		"new_installs",
		"revenue",
		"sessions",
	]);
	assert.deepEqual(Object.keys(row.body.previous).sort(), Object.keys(row.body.current).sort());
	assert.deepEqual(
		[(await api<Row>(`/games/${eur}/portfolio`)).body.currency, (await api<Row>(`/games/${eur}/portfolio`)).body.days],
		["EUR", 7],
		"a week unless asked",
	);
	// The row and the game's Overview are the same numbers.
	const overview = await api<{ current: Figures }>(`/games/${usd}/summary?from=${row.body.from}&to=${row.body.to}`);
	assert.equal(overview.body.current.sessions, row.body.current.sessions);

	// A viewer limited to one game reads that game's row only; there is no list of every game's figures.
	const token = "mw_pf_viewer_secret";
	await env.DB.prepare(
		"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES ('pf_viewer', ?, 'v', 'viewer', ?, 0, 0)",
	)
		.bind(await hashOf(token), JSON.stringify([usd]))
		.run();
	assert.equal((await api(`/games/${usd}/portfolio`, { token })).status, 200);
	assert.equal((await api(`/games/${eur}/portfolio`, { token })).status, 404);
	assert.equal((await api("/portfolio")).status, 404);

	// Only a week or a month: anything else is the caller's mistake, never a 500.
	for (const days of ["14", "0", "-7", "abc", "7.5", "", "7&days=30"])
		assert.equal((await api(`/games/${usd}/portfolio?days=${days}`)).status, 400, days);
	await api(`/games/${usd}`, { method: "DELETE", body: { confirm: "Portfolio USD" } });
	await api(`/games/${eur}`, { method: "DELETE", body: { confirm: "Portfolio EUR" } });
});

// R3-24: D1 runs at most 50 queries per Worker invocation on Workers Free. The Portfolio asks one row per request so
// that its cost doesn't grow with the number of games, and the Overview is the biggest read a page makes.
test("a portfolio row and the Overview each stay under D1's 50 queries per invocation", async () => {
	for (const path of ["/games/A/portfolio?days=30", "/games/A/summary"]) {
		const counted = countingStatements();
		const res = await handle(
			new Request(`http://x/api${path}`, { headers: { authorization: "Bearer s3cret" } }),
			counted.env,
		);
		assert.equal(res.status, 200, path);
		assert.ok(counted.count() > 0 && counted.count() < 50, `${path}: ${counted.count()} statements`);
	}
});

test("the experiments list carries each test's verdict, from the same results it shows", async () => {
	const variants = [
		{ name: "a", weight: 1, values: {} },
		{ name: "b", weight: 1, values: {} },
	];
	await api("/games/A/experiments", { method: "PUT", body: { id: "verdict_check", variants } });
	type Listed = Experiment & {
		results: { variant: string }[];
		verdict: { state: string; action: string; sentence: string; rows: { variant: string }[] };
	};
	const listed = (await api<{ experiments: Listed[] }>("/games/A/experiments")).body.experiments.find(
		(e) => e.id === "verdict_check",
	);
	assert.deepEqual(
		listed?.results.map((r) => r.variant),
		["a", "b"],
	);
	assert.deepEqual([listed?.verdict.state, listed?.verdict.action], ["collecting", "wait"]);
	assert.deepEqual(
		listed?.verdict.rows.map((r) => r.variant),
		["a", "b"],
	);
	assert.match(listed?.verdict.sentence ?? "", /at least 30 players/);
	await api("/games/A/experiments/verdict_check", { method: "DELETE" });
});

// D1 runs at most 50 queries per invocation on Workers Free, and each judged experiment costs one. Drafts have no
// installs to count, and only the 20 most recently stopped tests are judged with the running ones.
test("the experiments list of a game with 60 saved tests stays under D1's 50 queries", async () => {
	const { id } = (await api<Created>("/games", { method: "POST", body: { name: "Many tests" } })).body;
	const variants = JSON.stringify([
		{ name: "a", weight: 1, values: {} },
		{ name: "b", weight: 1, values: {} },
	]);
	const statuses = [
		...Array.from({ length: 10 }, () => "running"),
		...Array.from({ length: 40 }, () => "stopped"),
		...Array.from({ length: 10 }, () => "draft"),
	];
	await env.DB.batch(
		statuses.map((status, i) =>
			env.DB.prepare(
				"INSERT INTO experiments (project_id, id, name, status, variants, traffic, created_at, started_at, stopped_at) VALUES (?, ?, ?, ?, ?, 100, ?, ?, ?)",
			).bind(
				id,
				`t${i}`,
				`Test ${i}`,
				status,
				variants,
				i,
				status === "draft" ? null : i,
				status === "stopped" ? 1000 + i : null,
			),
		),
	);
	const counted = countingStatements();
	const res = await handle(
		new Request(`http://x/api/games/${id}/experiments`, { headers: { authorization: "Bearer s3cret" } }),
		counted.env,
	);
	assert.equal(res.status, 200);
	assert.ok(counted.count() < 50, `${counted.count()} statements`);
	type Listed = Experiment & { results: unknown[] | null; verdict: { state: string } | null };
	const listed = (await res.json<{ experiments: Listed[] }>()).experiments;
	assert.equal(listed.length, 60);
	const judged = (e: Listed) => e.verdict !== null && e.results !== null;
	assert.ok(listed.filter((e) => e.status === "running").every(judged), "every running test is judged");
	assert.ok(listed.filter((e) => e.status === "draft").every(judged), "a draft gets its empty results");
	const stopped = listed
		.filter((e) => e.status === "stopped")
		.sort((a, b) => (b.stopped_at ?? 0) - (a.stopped_at ?? 0));
	assert.ok(stopped.slice(0, 20).every(judged), "the 20 most recently stopped are judged");
	assert.ok(
		stopped.slice(20).every((e) => e.results === null && e.verdict === null),
		"older ones come without results",
	);
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Many tests" } });
});

test("the verdict judges a test by its saved plan, and a stopped one says it stopped before the answer", async () => {
	const exp = {
		id: "plan_check",
		status: "running",
		goal: "shop:buy",
		plan: { primary: "goal", mde: 0.05, auto: "off" },
		variants: [
			{ name: "a", weight: 1, values: {} },
			{ name: "b", weight: 1, values: {} },
		],
	};
	assert.equal((await api("/games/A/experiments", { method: "PUT", body: exp })).status, 200);
	// Two installs in "a", one of which reached the goal: a baseline of 50% to plan a 5% change from.
	await post(
		batch(
			{ install: "install-0101", session: "session-0101", ab: { plan_check: "a" } },
			{ type: "design", name: "shop:buy" },
		),
	);
	await post(batch({ install: "install-0102", session: "session-0102", ab: { plan_check: "a" } }));
	type Listed = Experiment & { verdict: { action: string; sentence: string } };
	const verdict = async () =>
		(await api<{ experiments: Listed[] }>("/games/A/experiments")).body.experiments.find((e) => e.id === "plan_check")
			?.verdict;
	const running = await verdict();
	assert.equal(running?.action, "wait");
	assert.match(running?.sentence ?? "", /^Still collecting: .*5% change in “shop:buy”/);
	await api("/games/A/experiments", { method: "PUT", body: { ...exp, status: "stopped" } });
	const stopped = await verdict();
	assert.equal(stopped?.action, "none");
	assert.match(stopped?.sentence ?? "", /^Stopped before the answer was clear: .*5% change in “shop:buy”\.$/);
	await api("/games/A/experiments/plan_check", { method: "DELETE" });
});

// --- Settings and channels (src/notify.ts): deployment-wide, so for members who manage every game.

type Settings = {
	email: { binding: boolean; from: string | null; suggested: string | null; ready: boolean; fix: string | null };
	status_page: { public: boolean; host: string | null; notes: unknown[] };
};
type Listed = {
	id: string;
	name: string;
	kind: string;
	target: string;
	created_at: number;
	last_ok: number | null;
	last_error: string | null;
	last_fix: string | null;
};
type Made = { id: string; secret: string; channel: Listed };
type Delivered = { ok: boolean; error?: string; fix?: string | null };

// Gives the Worker an Email Service binding for one test, recording what it sends (or throwing, with `refuse`).
function emailBinding(t: TestContext, refuse?: string) {
	const sent: EmailMessageBuilder[] = [];
	const binding: SendEmail = {
		send: async (m: EmailMessage | EmailMessageBuilder): Promise<EmailSendResult> => {
			if (refuse) throw Object.assign(new Error(`refused: ${refuse}`), { code: refuse });
			if ("subject" in m) sent.push(m);
			return { messageId: "m" };
		},
	};
	Object.assign(env, { EMAIL: binding });
	t.after(async () => {
		Reflect.deleteProperty(env, "EMAIL");
		await putSetting(env.DB, "mail:from", null);
	});
	return sent;
}
async function clearChannels() {
	await env.DB.prepare("DELETE FROM channels").run();
}

test("GET /settings shows the mail status, and PUT /settings/email sets and clears From", async (t) => {
	const before = await api<Settings>("/settings");
	assert.equal(before.status, 200);
	assert.equal(before.body.email.binding, false);
	assert.match(before.body.email.fix ?? "", /"send_email"/);
	assert.deepEqual(before.body.status_page, { public: false, host: null, notes: [] });
	emailBinding(t);
	for (const from of ["nope", "a@b", "two@example.com, more@example.com", 5])
		assert.equal((await api("/settings/email", { method: "PUT", body: { from } })).status, 400, String(from));
	const set = await api<Settings["email"]>("/settings/email", {
		method: "PUT",
		body: { from: " Alerts@Game.Example " },
	});
	assert.equal(set.status, 200);
	assert.deepEqual([set.body.from, set.body.ready, set.body.fix], ["alerts@game.example", true, null]);
	assert.equal((await api<{ features: { email: boolean } }>("/me")).body.features.email, true);
	const cleared = await api<Settings["email"]>("/settings/email", { method: "PUT", body: { from: null } });
	assert.deepEqual([cleared.body.from, cleared.body.ready], [null, false]);
	assert.equal((await api<{ features: { email: boolean } }>("/me")).body.features.email, false);
});

test("GET /me gives the database's size to who manages the deployment, and to nobody else", async (t) => {
	const size = async (headers?: Record<string, string>) =>
		(await api<{ database_bytes?: number | null }>("/me", headers ? { headers } : {})).body.database_bytes;
	const bytes = await size();
	assert.ok(typeof bytes === "number" && bytes > 10_000, String(bytes));
	// A host whose database doesn't say (celld) gives null, which the admin reads as unknown.
	const real = env.DB;
	const silent = new Proxy(real, {
		get(target, key) {
			if (key === "prepare")
				return (sql: string) =>
					sql === "SELECT 1" ? { all: async () => ({ results: [], meta: {} }) } : target.prepare(sql);
			const value: unknown = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	t.after(() => Object.assign(env, { DB: real }));
	Object.assign(env, { DB: silent });
	assert.equal(await size(), null);
});

// Workers AI is optional: the tests run without it (test/worker.ts), and a deployment can have it or not.
test("features.ai follows the binding", async (t) => {
	const ai = async () => (await api<{ features: { ai: boolean } }>("/me")).body.features.ai;
	assert.equal(env.AI, undefined, "the test harness starts without Workers AI");
	assert.equal(await ai(), false);
	Object.assign(env, { AI: { run: async () => ({ response: "" }) } });
	t.after(() => Reflect.deleteProperty(env, "AI"));
	assert.equal(await ai(), true);
});

// An OpenAI-compatible provider (AI_BASE_URL) turns the agent on without the binding, as on celld.
test("features.ai and Settings → AI follow AI_BASE_URL too, showing only its origin", async (t) => {
	t.after(() => Object.assign(env, { AI_BASE_URL: "" }));
	Object.assign(env, { AI_BASE_URL: "https://user:pass@llm.example/v1?api-version=1" });
	assert.equal((await api<{ features: { ai: boolean } }>("/me")).body.features.ai, true);
	const view = await api<AiView>("/settings/ai");
	assert.deepEqual([view.body.connected, view.body.provider], [true, "https://llm.example"]);
	Object.assign(env, { AI_BASE_URL: "" });
	assert.equal((await api<AiView>("/settings/ai")).body.provider, null, "Workers AI, or nothing");
});

test("POST /settings/email/test sends to the given address and says it worked; without To the admin token is asked for one", async (t) => {
	const sent = emailBinding(t);
	await api("/settings/email", { method: "PUT", body: { from: "alerts@game.example" } });
	const ok = await api<Delivered>("/settings/email/test", { method: "POST", body: { to: "me@example.com" } });
	assert.deepEqual([ok.status, ok.body], [200, { ok: true }]);
	assert.deepEqual(sent[0].to, ["me@example.com"]);
	assert.equal(sent[0].from, "alerts@game.example");
	const none = await api<Refusal>("/settings/email/test", { method: "POST", body: {} });
	assert.equal(none.status, 400);
	assert.match(none.body.error, /to/);
	assert.equal((await api("/settings/email/test", { method: "POST", body: { to: "nope" } })).status, 400);
});

test("a test email Email Service refuses answers with the fix", async (t) => {
	emailBinding(t, "E_SENDER_NOT_VERIFIED");
	await api("/settings/email", { method: "PUT", body: { from: "alerts@game.example" } });
	const refused = await api<Delivered>("/settings/email/test", { method: "POST", body: { to: "me@example.com" } });
	assert.equal(refused.status, 200);
	assert.equal(refused.body.ok, false);
	assert.match(refused.body.fix ?? "", /^Onboard game\.example in Cloudflare Email Service/);
});

test("a channel's secret is shown once when it is made, and the list never shows it", async (t) => {
	t.after(clearChannels);
	const made = await api<Made>("/channels", {
		method: "POST",
		body: { name: "Ops hook", kind: "webhook", target: "https://hooks.example.com/maywind?key=query-secret" },
	});
	assert.equal(made.status, 201);
	assert.match(made.body.id, /^ch_[0-9a-f]{16}$/);
	assert.match(made.body.secret, /^[0-9a-f]{64}$/);
	const slack = await api<Made>("/channels", {
		method: "POST",
		body: { name: "Slack", kind: "slack", target: "https://hooks.slack.com/services/T0/B0/slack-token" },
	});
	assert.equal(slack.status, 201);
	const list = await api<{ channels: Listed[] }>("/channels");
	assert.equal(list.status, 200);
	const raw = JSON.stringify(list.body);
	for (const hidden of [made.body.secret, slack.body.secret, "slack-token", "query-secret"])
		assert.ok(!raw.includes(hidden), hidden);
	assert.ok(list.body.channels.every((c) => !("secret" in c)));
	assert.deepEqual(
		list.body.channels.map((c) => [c.name, c.kind]),
		[
			["Ops hook", "webhook"],
			["Slack", "slack"],
		],
	);
	// The audit log records who made which channel, never its address.
	const logged = await oneRow<{ target: string; detail: string }>(
		"SELECT target, detail FROM audit WHERE action = 'channel.create' ORDER BY id DESC LIMIT 1",
	);
	assert.equal(logged.target, slack.body.id);
	assert.ok(!logged.detail.includes("slack-token"), logged.detail);
});

test("channels refuse private addresses and an email channel without the binding, and stop at 20", async (t) => {
	t.after(clearChannels);
	const refused = await api<Refusal>("/channels", {
		method: "POST",
		body: { name: "Inside", kind: "webhook", target: "https://192.168.1.10/hook" },
	});
	assert.equal(refused.status, 400);
	const noMail = await api<Refusal>("/channels", {
		method: "POST",
		body: { name: "Mail", kind: "email", target: "ops@example.com" },
	});
	assert.equal(noMail.status, 400);
	assert.match(noMail.body.error, /"send_email"/);
	for (const body of [
		{ name: "", kind: "webhook", target: "https://hooks.example.com/x" },
		{ name: "Hook", kind: "pager", target: "https://hooks.example.com/x" },
		{ name: "Hook", kind: "webhook", target: 5 },
	])
		assert.equal((await api("/channels", { method: "POST", body })).status, 400, JSON.stringify(body));
	for (let i = 0; i < 20; i++)
		assert.equal(
			(
				await api("/channels", {
					method: "POST",
					body: { name: `Hook ${i}`, kind: "webhook", target: `https://hooks.example.com/${i}` },
				})
			).status,
			201,
		);
	const full = await api<Refusal>("/channels", {
		method: "POST",
		body: { name: "One more", kind: "webhook", target: "https://hooks.example.com/21" },
	});
	assert.equal(full.status, 409);
	assert.match(full.body.error, /20 channels/);
});

test("an email channel is made once the binding is there, tested, and deleted", async (t) => {
	t.after(clearChannels);
	const sent = emailBinding(t);
	await api("/settings/email", { method: "PUT", body: { from: "alerts@game.example" } });
	const made = await api<Made>("/channels", {
		method: "POST",
		body: { name: "Ops", kind: "email", target: "ops@example.com, lead@example.com" },
	});
	assert.equal(made.status, 201);
	assert.equal(made.body.channel.target, "ops@example.com, lead@example.com");
	const tested = await api<Delivered>(`/channels/${made.body.id}/test`, { method: "POST" });
	assert.deepEqual([tested.status, tested.body], [200, { ok: true }]);
	assert.deepEqual(sent[0].to, ["ops@example.com", "lead@example.com"]);
	assert.match(sent[0].subject, /test/i);
	const listed = (await api<{ channels: Listed[] }>("/channels")).body.channels[0];
	assert.ok(listed.last_ok);
	assert.equal((await api(`/channels/${made.body.id}`, { method: "DELETE" })).status, 200);
	assert.deepEqual((await api<{ channels: Listed[] }>("/channels")).body.channels, []);
	assert.equal((await api(`/channels/${made.body.id}`, { method: "DELETE" })).status, 404);
	assert.equal((await api(`/channels/${made.body.id}/test`, { method: "POST" })).status, 404);
});

test("testing a webhook channel posts a signed test message that links to the admin", async (t) => {
	t.after(clearChannels);
	const made = await api<Made>("/channels", {
		method: "POST",
		body: { name: "Hook", kind: "webhook", target: "https://hooks.example.com/test" },
	});
	const bodies: string[] = [];
	const fake = mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init: RequestInit = {}) => {
		bodies.push(typeof init.body === "string" ? init.body : "");
		return new Response("ok");
	});
	t.after(() => fake.mock.restore());
	assert.deepEqual((await api<Delivered>(`/channels/${made.body.id}/test`, { method: "POST" })).body, { ok: true });
	const sent = JSON.parse(bodies[0]) as { event: string; url: string };
	assert.equal(sent.event, "test");
	assert.equal(sent.url, "http://x/#/settings");
});

// --- raw events out

type EventPage = { events: RawEvent[]; next: string | null };
type InstallPage = { installs: { install: string }[]; next: string | null };

test("raw events page as JSON over a range of days, and installs by id", async () => {
	await post(batch({ install: "raw-install-1" }, { type: "design", name: "raw-tap" }));
	const page = await api<EventPage>(`/games/A/events?from=${today}&to=${today}&types=design&limit=1`);
	assert.equal(page.status, 200);
	// A page reads one of the game's events here, so it holds that one or none (the game's first today is a level).
	assert.deepEqual(page.body.events, []);
	// The cursor is opaque and sealed to the game: it says nothing of the deployment's event count, and another game's
	// page refuses it.
	assert.match(String(page.body.next), /^[\w-]{30,}$/);
	const elsewhere = await api<Refusal>(`/games/B/events?from=${today}&to=${today}&after=${page.body.next}`);
	assert.equal(elsewhere.status, 400);
	let after = page.body.next;
	const seen: RawEvent[] = [];
	while (after !== null) {
		const more = await api<EventPage>(`/games/A/events?from=${today}&to=${today}&types=design&after=${after}`);
		assert.equal(more.status, 200);
		seen.push(...more.body.events);
		after = more.body.next;
	}
	assert.ok(seen.some((e) => e.install === "raw-install-1" && e.name === "raw-tap"));
	assert.ok(
		seen.every((e) => !("rid" in e)),
		"no event carries the deployment-wide row id",
	);
	assert.ok(!seen.some((e) => e.name === "b-secret"), "another game's events never");
	const installs = await api<InstallPage>("/games/A/installs?limit=10000");
	assert.equal(installs.status, 200);
	assert.equal(installs.body.next, null);
	assert.ok(installs.body.installs.some((i) => i.install === "raw-install-1"));
	assert.ok(!installs.body.installs.some((i) => i.install === "install-000b"));
});

test("raw events answer 400 for a missing or bad range, an unknown type, a bad cursor or limit", async () => {
	const day = "2026-11-01";
	for (const [query, error] of [
		["", /from and to/],
		[`from=${day}`, /from and to/],
		[`to=${day}`, /from and to/],
		["from=2026-11-02&to=2026-11-01", /from and to/],
		["from=2026-02-30&to=2026-03-01", /from and to/],
		["from=2026-01-01&to=2026-04-04", /92 days/],
		[`from=${day}&to=${day}&types=design,bogus`, /types/],
		[`from=${day}&to=${day}&after=-1`, /after/],
		[`from=${day}&to=${day}&after=x`, /after/],
		[`from=${day}&to=${day}&after=1.`, /after/],
		[`from=${day}&to=${day}&after=.5`, /after/],
		[`from=${day}&to=${day}&after=1.5.6`, /after/],
		[`from=${day}&to=${day}&after=5.5`, /after/],
		[`from=${day}&to=${day}&after=6.5`, /after/],
		[`from=${day}&to=${day}&after=1.99999999999999999999`, /after/],
		[`from=${day}&to=${day}&after=7`, /after/],
		[`from=${day}&to=${day}&after=1.5`, /after/],
		[`from=${day}&to=${day}&after=${"A".repeat(40)}`, /after/],
		[`from=${day}&to=${day}&limit=0`, /limit/],
		[`from=${day}&to=${day}&limit=10001`, /limit/],
		[`from=${day}&to=${day}&limit=ten`, /limit/],
	] as const) {
		const res = await api<Refusal>(`/games/A/events?${query}`);
		assert.equal(res.status, 400, query);
		assert.match(res.body.error, error, query);
	}
	// 92 days apart is the longest range; 0 is the first page, as is leaving after out.
	assert.equal((await api("/games/A/events?from=2026-01-01&to=2026-04-03")).status, 200);
	assert.equal((await api(`/games/A/events?from=${day}&to=${day}&after=0`)).status, 200);
	for (const [query, error] of [
		["limit=0", /limit/],
		["limit=10001", /limit/],
		[`after=${"x".repeat(201)}`, /after/],
	] as const) {
		const res = await api<Refusal>(`/games/A/installs?${query}`);
		assert.equal(res.status, 400, query);
		assert.match(res.body.error, error, query);
	}
});

test("viewer can't page raw events, nor can a share link", async () => {
	const token = "mw_raw_viewer_secret";
	await env.DB.prepare(
		"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES ('raw_viewer', ?, 'v', 'viewer', '[\"A\"]', 0, 0)",
	)
		.bind(await hashOf(token))
		.run();
	const s = await shared("A", "raw_share", [{ metric: "dau" }]);
	for (const path of [`/games/A/events?from=${today}&to=${today}`, "/games/A/installs"]) {
		const viewer = await api<Refusal>(path, { token });
		assert.equal(viewer.status, 403, path);
		assert.equal(viewer.body.error, "Your role can't do that.");
		assert.equal((await asShare(s.token, path)).status, 403, path);
	}
});

// --- the daily export's settings (src/settings.ts, src/jobs/export.ts)

type ExportView = {
	target: "r2" | "s3" | "off";
	endpoint: string | null;
	bucket: string | null;
	region: string | null;
	prefix: string;
	games: "*" | string[];
	r2: boolean;
	s3: boolean;
	last: { day: string; files: number; error: string | null; fix: string | null } | null;
};
const S3_EXPORT = {
	target: "s3",
	endpoint: "https://s3.eu-west-1.amazonaws.com",
	bucket: "studio-exports",
	region: "eu-west-1",
	prefix: "maywind/raw",
	games: "*",
};
// The S3 secrets (and, with `r2`, a fake EXPORTS binding recording its calls) for one test.
function exportSecrets(t: TestContext, { r2 = false } = {}) {
	const calls: string[] = [];
	Object.assign(env, { EXPORT_S3_KEY_ID: "AKIDROUTETEST", EXPORT_S3_SECRET: "route-secret-value-0000" });
	if (r2)
		Object.assign(env, {
			EXPORTS: {
				put: async (key: string) => {
					calls.push(`put ${key}`);
					return null;
				},
				delete: async (key: string) => {
					calls.push(`delete ${key}`);
				},
			},
		});
	t.after(async () => {
		for (const key of ["EXPORT_S3_KEY_ID", "EXPORT_S3_SECRET", "EXPORTS"]) Reflect.deleteProperty(env, key);
		await putSetting(env.DB, "export", null);
	});
	return calls;
}

test("GET /settings/export says what the deployment has, and never shows the credentials", async (t) => {
	const off = await api<ExportView>("/settings/export");
	assert.equal(off.status, 200);
	assert.deepEqual(off.body, {
		target: "off",
		endpoint: null,
		bucket: null,
		region: null,
		prefix: "",
		games: "*",
		r2: false,
		s3: false,
		last: null,
	});
	exportSecrets(t, { r2: true });
	assert.equal((await api("/settings/export", { method: "PUT", body: S3_EXPORT })).status, 200);
	const on = await api<ExportView>("/settings/export");
	assert.deepEqual([on.body.target, on.body.r2, on.body.s3, on.body.prefix], ["s3", true, true, "maywind/raw"]);
	const shown = JSON.stringify(on.body);
	assert.ok(!shown.includes("AKIDROUTETEST") && !shown.includes("route-secret-value"), shown);
	const audit = await oneRow<{ detail: string }>(
		"SELECT detail FROM audit WHERE action = 'settings.export' ORDER BY id DESC LIMIT 1",
	);
	assert.match(audit.detail, /studio-exports/);
});

test("PUT /settings/export refuses what it can't use: a private endpoint, a bad prefix, a missing binding or secret", async (t) => {
	const refused = async (body: Record<string, unknown>) => {
		const res = await api<Refusal>("/settings/export", { method: "PUT", body: { ...S3_EXPORT, ...body } });
		assert.equal(res.status, 400, JSON.stringify(body));
		return res.body.error;
	};
	assert.match(await refused({}), /EXPORT_S3_KEY_ID/, "S3 without the secrets says how to set them");
	assert.match(await refused({ target: "r2" }), /wrangler r2 bucket create/, "R2 without the binding says how");
	exportSecrets(t);
	for (const endpoint of [
		"https://localhost:9000",
		"https://10.0.0.5",
		"https://169.254.169.254",
		"https://minio.internal",
		"https://[::1]",
	])
		assert.match(await refused({ endpoint }), /private/, endpoint);
	assert.match(await refused({ endpoint: "http://s3.example.com" }), /https/);
	assert.match(await refused({ endpoint: "https://key:secret@s3.example.com" }), /user name/);
	assert.match(await refused({ endpoint: undefined }), /endpoint/);
	assert.match(await refused({ bucket: "" }), /bucket/);
	assert.match(await refused({ region: "" }), /region/);
	for (const prefix of ["/raw", "a/../b", "..", ".", "./raw", "a/./b", "raw/.", "a//b", "x".repeat(201), "sp ace", 5])
		assert.match(await refused({ prefix }), /prefix/, String(prefix));
	assert.match(await refused({ games: ["no-such-game"] }), /no-such-game/);
	assert.match(await refused({ games: "some" }), /games/);
	assert.match(await refused({ target: "ftp" }), /target/);
	// A trailing slash is dropped, an endpoint keeps only its origin, and the games are checked.
	const set = await api<ExportView>("/settings/export", {
		method: "PUT",
		body: { ...S3_EXPORT, endpoint: "https://s3.eu-west-1.amazonaws.com/", prefix: "maywind/", games: ["A"] },
	});
	assert.equal(set.status, 200);
	assert.deepEqual(
		[set.body.endpoint, set.body.prefix, set.body.games],
		["https://s3.eu-west-1.amazonaws.com", "maywind", ["A"]],
	);
	// Off keeps the rest for next time.
	const off = await api<ExportView>("/settings/export", { method: "PUT", body: { ...S3_EXPORT, target: "off" } });
	assert.deepEqual([off.status, off.body.target, off.body.bucket], [200, "off", "studio-exports"]);
});

test("POST /settings/export/test writes and deletes <prefix>/.maywind-test, and says what failed", async (t) => {
	const calls = exportSecrets(t, { r2: true });
	assert.equal((await api("/settings/export/test", { method: "POST" })).status, 400, "export is off");
	await api("/settings/export", { method: "PUT", body: { ...S3_EXPORT, target: "r2" } });
	const r2 = await api<{ ok: boolean }>("/settings/export/test", { method: "POST" });
	assert.deepEqual([r2.status, r2.body], [200, { ok: true }]);
	assert.deepEqual(calls, ["put maywind/raw/.maywind-test", "delete maywind/raw/.maywind-test"]);
	await api("/settings/export", { method: "PUT", body: S3_EXPORT });
	let reply = () => new Response(null, { status: 200 });
	const sent: string[] = [];
	const fake = mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
		sent.push(`${init.method} ${input instanceof Request ? input.url : input.toString()}`);
		return reply();
	});
	t.after(() => fake.mock.restore());
	const s3 = await api<{ ok: boolean }>("/settings/export/test", { method: "POST" });
	assert.deepEqual(s3.body, { ok: true });
	const key = "https://s3.eu-west-1.amazonaws.com/studio-exports/maywind/raw/.maywind-test";
	assert.deepEqual(sent, [`PUT ${key}`, `DELETE ${key}`]);
	reply = () =>
		new Response("<Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist</Message></Error>", {
			status: 404,
		});
	const failed = await api<{ ok: false; error: string; fix: string | null }>("/settings/export/test", {
		method: "POST",
	});
	assert.equal(failed.status, 200);
	assert.equal(failed.body.error, "NoSuchBucket: The specified bucket does not exist");
	assert.match(failed.body.fix ?? "", /bucket/);
});

// --- a game's retention period, and erasing one install on request

test("a game's retention is 7 to 3650 days or forever, set by PATCH and read back with the game", async () => {
	const made = (await api<Created>("/games", { method: "POST", body: { name: "Retained" } })).body;
	type Read = { name: string; retention_days: number | null };
	assert.equal((await api<Read>(`/games/${made.id}`)).body.retention_days, null, "kept forever by default");
	const set = await api<Read>(`/games/${made.id}`, { method: "PATCH", body: { retention_days: 90 } });
	assert.equal(set.status, 200);
	assert.deepEqual([set.body.name, set.body.retention_days], ["Retained", 90]);
	assert.equal((await api<Read>(`/games/${made.id}`)).body.retention_days, 90);
	// A rename leaves the retention as it is, and both can go in one request.
	await api(`/games/${made.id}`, { method: "PATCH", body: { name: "Retained 2" } });
	assert.equal((await api<Read>(`/games/${made.id}`)).body.retention_days, 90);
	const both = await api<Read>(`/games/${made.id}`, {
		method: "PATCH",
		body: { name: "Retained 3", retention_days: 7 },
	});
	assert.deepEqual([both.body.name, both.body.retention_days], ["Retained 3", 7]);
	for (const bad of [6, 3651, 30.5, "30", true, -1, 0])
		assert.equal(
			(await api<Refusal>(`/games/${made.id}`, { method: "PATCH", body: { retention_days: bad } })).status,
			400,
			String(bad),
		);
	assert.equal((await api(`/games/${made.id}`, { method: "PATCH", body: {} })).status, 400, "nothing to change");
	const forever = await api<Read>(`/games/${made.id}`, { method: "PATCH", body: { retention_days: null } });
	assert.equal(forever.body.retention_days, null);
	const audited = await oneRow<{ action: string; detail: string }>(
		"SELECT action, detail FROM audit WHERE game = ? ORDER BY id DESC LIMIT 1",
		made.id,
	);
	assert.deepEqual([audited.action, JSON.parse(audited.detail)], ["game.update", { retention_days: null }]);
	await api(`/games/${made.id}`, { method: "DELETE", body: { confirm: "Retained 3" } });
});

// --- a new game key, and turning the old one off

test("a game gets a new key, both keys work until the old one is turned off, and its data stays", async () => {
	const made = (await api<Created>("/games", { method: "POST", body: { name: "Rekeyed" } })).body;
	type Read = { public_key: string; previous_key: string | null };
	const read = async () => (await api<Read>(`/games/${made.id}`)).body;
	const sends = async (key: string, install: string) => (await post(batch({ key, install }))).status;
	assert.equal((await read()).previous_key, null);
	assert.equal(
		(await api<Refusal>(`/games/${made.id}/key/previous`, { method: "DELETE" })).status,
		409,
		"no old key to turn off",
	);

	const rotated = await api<Read>(`/games/${made.id}/key`, { method: "POST" });
	assert.equal(rotated.status, 200);
	assert.match(rotated.body.public_key, /^pk_[0-9a-f]{36}$/);
	assert.notEqual(rotated.body.public_key, made.key);
	assert.equal(rotated.body.previous_key, made.key);
	const { public_key, previous_key } = await read();
	assert.deepEqual({ public_key, previous_key }, rotated.body);
	assert.equal(await sends(made.key, "rekey-old-0001"), 204, "builds already out keep sending");
	assert.equal(await sends(public_key, "rekey-new-0001"), 204);
	assert.equal(await count(made.id), 2, "one game's events, whichever key sent them");

	const again = await api<Refusal>(`/games/${made.id}/key`, { method: "POST" });
	assert.equal(again.status, 409, "one old key at a time");
	assert.match(again.body.error, /Turn off the old key first/);
	assert.deepEqual(await read().then((g) => [g.public_key, g.previous_key]), [public_key, made.key]);

	const retired = await api<Read>(`/games/${made.id}/key/previous`, { method: "DELETE" });
	assert.deepEqual([retired.status, retired.body], [200, { public_key, previous_key: null }]);
	assert.equal(await env.KEYS.get(made.key), null, "the old key is gone");
	assert.equal(await env.KEYS.get(public_key), made.id);
	assert.equal(await sends(public_key, "rekey-new-0002"), 204);
	const { results } = await env.DB.prepare("SELECT action FROM audit WHERE game = ? ORDER BY id")
		.bind(made.id)
		.all<{ action: string }>();
	assert.deepEqual(
		results.map((r) => r.action),
		["game.create", "game.rotate_key", "game.retire_key"],
		"a refusal isn't audited",
	);

	// Deleting the game in the middle of a rotation takes both keys.
	const last = (await api<Read>(`/games/${made.id}/key`, { method: "POST" })).body;
	await api(`/games/${made.id}`, { method: "DELETE", body: { confirm: "Rekeyed" } });
	assert.deepEqual([await env.KEYS.get(last.public_key), await env.KEYS.get(public_key)], [null, null]);
});

test("two requests for a new key at once make one, and leave no stray key working", async () => {
	const made = (await api<Created>("/games", { method: "POST", body: { name: "Rekeyed twice" } })).body;
	const replies = await Promise.all([0, 1].map(() => api(`/games/${made.id}/key`, { method: "POST" })));
	assert.deepEqual(
		replies.map((r) => r.status).sort((a, b) => a - b),
		[200, 409],
	);
	const { keys } = await env.KEYS.list({ prefix: "pk_" });
	const working: string[] = [];
	for (const { name } of keys) if ((await env.KEYS.get(name)) === made.id) working.push(name);
	assert.equal(working.length, 2, "the new key and the old one");
	await api(`/games/${made.id}`, { method: "DELETE", body: { confirm: "Rekeyed twice" } });
});

test("the demo game keeps its key: the example page and the docs name it", async () => {
	const res = await api<Refusal>("/games/demo/key", { method: "POST" });
	assert.equal(res.status, 400);
	assert.match(res.body.error, /demo game/);
});

const sha256 = async (text: string) =>
	Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toString("hex");

test("the audit row holds a hash, not the install id", async () => {
	const install = "audit-erase-0001";
	await post(batch({ install }));
	const res = await api<{ events: number; more: boolean }>(`/games/A/installs/${install}/erase`, { method: "POST" });
	assert.equal(res.status, 200);
	assert.deepEqual(res.body, { events: 1, more: false });
	const row = await oneRow<{ action: string; game: string; target: string; detail: string | null }>(
		"SELECT action, game, target, detail FROM audit WHERE action = 'game.erase_install' ORDER BY id DESC LIMIT 1",
	);
	assert.deepEqual([row.action, row.game, row.target], ["game.erase_install", "A", await sha256(install)]);
	const everything = JSON.stringify(
		(await env.DB.prepare("SELECT * FROM audit").all<Record<string, unknown>>()).results,
	);
	assert.ok(!everything.includes(install), "the install id is nowhere in the audit log");
});

test("erasing an install: an unknown one is 404, a malformed one 400, and another game's install is out of reach", async () => {
	assert.equal((await api<Refusal>("/games/A/installs/never-seen-01/erase", { method: "POST" })).status, 404);
	for (const bad of ["short", "x".repeat(65), "has.dot-in-it", "sp%20ace-0001"])
		assert.equal((await api<Refusal>(`/games/A/installs/${bad}/erase`, { method: "POST" })).status, 400, bad);
	// install-000b sends to game B only: through A it is unknown, and B keeps its events.
	const before = await count("B");
	assert.equal((await api<Refusal>("/games/A/installs/install-000b/erase", { method: "POST" })).status, 404);
	assert.equal(await count("B"), before);
	// Nothing refused is audited.
	const refused = await oneRow<{ n: number }>(
		"SELECT COUNT(*) AS n FROM audit WHERE action = 'game.erase_install' AND target IN (?, ?)",
		await sha256("never-seen-01"),
		await sha256("install-000b"),
	);
	assert.equal(refused.n, 0);
});

const rowsFor = async (game: string, install: string) => {
	const n = async (table: string) =>
		(
			await oneRow<{ n: number }>(
				`SELECT COUNT(*) AS n FROM ${table} WHERE project_id = ? AND install_id = ?`,
				game,
				install,
			)
		).n;
	return `${await n("events")} events, ${await n("install_log")} installs, ${await n("assignments")} assignments`;
};

test("erasing an install in a running experiment removes its assignment, its results recount, and a later batch is a new install", async () => {
	const game = (await api<Created>("/games", { method: "POST", body: { name: "Erased in a test" } })).body;
	const variants = [
		{ name: "a", weight: 1, values: {} },
		{ name: "b", weight: 1, values: {} },
	];
	await api(`/games/${game.id}/experiments`, { method: "PUT", body: { id: "erase_ab", status: "running", variants } });
	const earlier = Date.now() - 3 * 86_400_000;
	for (const install of ["erase-ab-gone", "erase-ab-kept"])
		assert.equal((await post(batch({ key: game.key, install, ab: { erase_ab: "a" } }, { ts: earlier }))).status, 204);
	type Listed = { experiments: { id: string; results: { variant: string; installs: number }[] }[] };
	const installsIn = async () =>
		(await api<Listed>(`/games/${game.id}/experiments`)).body.experiments
			.find((e) => e.id === "erase_ab")
			?.results.map((r) => [r.variant, r.installs]);
	assert.deepEqual(await installsIn(), [
		["a", 2],
		["b", 0],
	]);

	const erased = await api(`/games/${game.id}/installs/erase-ab-gone/erase`, { method: "POST" });
	assert.equal(erased.status, 200);
	assert.equal(await rowsFor(game.id, "erase-ab-gone"), "0 events, 0 installs, 0 assignments");
	assert.equal(await rowsFor(game.id, "erase-ab-kept"), "1 events, 1 installs, 1 assignments");
	assert.deepEqual(await installsIn(), [
		["a", 1],
		["b", 0],
	]);

	// The game wasn't updated: the same install sends again, with the variant it kept. It is a new install from today.
	assert.equal((await post(batch({ key: game.key, install: "erase-ab-gone", ab: { erase_ab: "a" } }))).status, 204);
	assert.equal(await rowsFor(game.id, "erase-ab-gone"), "1 events, 1 installs, 1 assignments");
	const first = await oneRow<{ first_day: string }>(
		"SELECT first_day FROM install_log WHERE project_id = ? AND install_id = 'erase-ab-gone'",
		game.id,
	);
	assert.equal(first.first_day, today);
	assert.deepEqual(await installsIn(), [
		["a", 2],
		["b", 0],
	]);
	await api(`/games/${game.id}`, { method: "DELETE", body: { confirm: "Erased in a test" } });
});

// --- the reporting currency (src/fx.ts, src/settings.ts): revenue converted at the ECB's daily rates

type CurrencyView = {
	value: string | null;
	options: string[];
	latest: string | null;
	rates?: { ok: true; outcome: string } | { ok: false; error: string };
};
const ECB_FILES: Record<string, string> = {
	[ECB_DAILY]: readFileSync("test/fixtures/ecb-daily.xml", "utf8"),
	[ECB_90_DAYS]: readFileSync("test/fixtures/ecb-hist-90d.xml", "utf8"),
};
/** The ECB, faked (R6-4): the addresses asked for, answered with the fixtures, or `status` with an error page. */
function fakeEcb(t: TestContext, status = 200) {
	const asked: string[] = [];
	const fake = mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
		const url = input instanceof Request ? input.url : input.toString();
		asked.push(url);
		return status === 200 ? new Response(ECB_FILES[url] ?? "") : new Response("<html>down</html>", { status });
	});
	t.after(async () => {
		fake.mock.restore();
		await putSetting(env.DB, CURRENCY_SETTING, null);
		await putSetting(env.DB, FX_HISTORY, null);
		await env.DB.prepare("DELETE FROM fx_rates").run();
	});
	return asked;
}

test("PUT /settings/currency sets the reporting currency, backfills 90 days of rates the first time, and is audited", async (t) => {
	const asked = fakeEcb(t);
	await env.DB.prepare("DELETE FROM fx_rates").run();
	const before = await api<{ currency: CurrencyView }>("/settings");
	assert.deepEqual(before.body.currency, { value: null, options: [...ECB_CURRENCIES], latest: null });
	assert.equal(before.body.currency.options[0], "EUR");
	for (const currency of ["usd", "ARS", 5, "", "EURO", undefined]) {
		const res = await api<Refusal>("/settings/currency", { method: "PUT", body: { currency } });
		assert.equal(res.status, 400, String(currency));
		assert.match(res.body.error, /one of the ECB's currencies .* or null/);
	}
	const set = await api<CurrencyView>("/settings/currency", { method: "PUT", body: { currency: "EUR" } });
	assert.equal(set.status, 200);
	assert.deepEqual(
		[set.body.value, set.body.latest, set.body.rates],
		["EUR", "2026-11-30", { ok: true, outcome: "3 days of rates from the ECB's 90-day history, latest 2026-11-30" }],
	);
	assert.deepEqual(asked, [ECB_90_DAYS], "the first time: the 90 days");
	const audit = await oneRow<{ detail: string }>(
		"SELECT detail FROM audit WHERE action = 'settings.currency' ORDER BY id DESC LIMIT 1",
	);
	assert.match(audit.detail, /EUR/);
	// Another currency: the rates are there already, nothing is fetched.
	const gbp = await api<CurrencyView>("/settings/currency", { method: "PUT", body: { currency: "GBP" } });
	assert.deepEqual([gbp.body.value, gbp.body.rates, asked.length], ["GBP", undefined, 1]);
	assert.equal((await api<{ currency: CurrencyView }>("/settings")).body.currency.value, "GBP");
	const off = await api<CurrencyView>("/settings/currency", { method: "PUT", body: { currency: null } });
	assert.deepEqual([off.body.value, off.body.latest], [null, "2026-11-30"]);
	assert.equal(await getSetting(env.DB, CURRENCY_SETTING), null);
});

test("a backfill that fails still sets the currency, says why, and leaves the 90 days to the fx job", async (t) => {
	fakeEcb(t, 503);
	const set = await api<CurrencyView>("/settings/currency", { method: "PUT", body: { currency: "USD" } });
	assert.equal(set.status, 200);
	assert.equal(set.body.value, "USD");
	assert.equal(set.body.rates?.ok, false);
	assert.match(set.body.rates && !set.body.rates.ok ? set.body.rates.error : "", /The ECB answered 503/);
	assert.equal(await getSetting(env.DB, FX_HISTORY), null, "the next fx run fetches the 90 days");
});

test("with a reporting currency a portfolio row's revenue is in it, whatever each game was paid in", async (t) => {
	fakeEcb(t);
	const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
	await storeRates(env.DB, [{ day: yesterday, rates: { USD: 1.25, GBP: 0.8 } }]);
	const t0 = Date.now() - 1000;
	const money = async (name: string, currency: string, value: number) => {
		const { id, key } = (await api<Created>("/games", { method: "POST", body: { name } })).body;
		await post(
			batch({
				key,
				install: `install-${id}`,
				session: `session-${id}`,
				events: [
					{ type: "session_start", ts: t0 },
					{ type: "business", name: "pack", value, currency, ts: t0 },
				],
			}),
		);
		return id;
	};
	const usd = await money("Converted USD", "USD", 2.5);
	const eur = await money("Converted EUR", "EUR", 4);
	await putSetting(env.DB, CURRENCY_SETTING, "EUR");
	type Row = { currency: string; current: Record<string, number | null> };
	const rows = await Promise.all([usd, eur].map(async (id) => (await api<Row>(`/games/${id}/portfolio`)).body));
	// Today has no rate yet: yesterday's.
	assert.deepEqual(
		rows.map((r) => [r.currency, r.current.revenue]),
		[
			["EUR", 2],
			["EUR", 4],
		],
	);
	await api(`/games/${usd}`, { method: "DELETE", body: { confirm: "Converted USD" } });
	await api(`/games/${eur}`, { method: "DELETE", body: { confirm: "Converted EUR" } });
});

type AiView = {
	connected: boolean;
	/** The origin of AI_BASE_URL, or null on Workers AI. */
	provider: string | null;
	model: string;
	daily_messages: number;
	daily_messages_per_member: number;
	today: { messages: number; input: number; output: number };
	mine: { messages: number; input: number; output: number };
};

test("AI limits are settable by owners only", async () => {
	await env.DB.prepare("DELETE FROM ai_usage").run();
	const first = await api<AiView>("/settings/ai");
	assert.equal(first.status, 200);
	assert.deepEqual(
		[first.body.connected, first.body.daily_messages, first.body.daily_messages_per_member],
		[false, 200, 50],
		"no binding in tests; the defaults",
	);
	assert.equal(first.body.model, env.AI_MODEL || DEFAULT_MODEL);
	const set = await api<AiView>("/settings/ai", {
		method: "PUT",
		body: { daily_messages: 30, daily_messages_per_member: 0 },
	});
	assert.equal(set.status, 200);
	assert.deepEqual([set.body.daily_messages, set.body.daily_messages_per_member], [30, 0]);
	assert.equal(await getSetting(env.DB, AI_DAILY_MESSAGES), "30");
	assert.equal(await getSetting(env.DB, AI_DAILY_PER_MEMBER), "0");
	const audit = await oneRow<{ detail: string }>(
		"SELECT detail FROM audit WHERE action = 'settings.ai' ORDER BY id DESC LIMIT 1",
	);
	assert.match(audit.detail, /30/);
	// A member without manage_team is refused, and nothing changes.
	await account("ai-viewer");
	const cookie = `__Host-mw_session=${await userSession(env, "ai-viewer", 0)}`;
	const refused = await api("/settings/ai", {
		method: "PUT",
		token: null,
		headers: { cookie },
		body: { daily_messages: 1, daily_messages_per_member: 1 },
	});
	assert.equal(refused.status, 403);
	assert.equal(await getSetting(env.DB, AI_DAILY_MESSAGES), "30");
	// An admin of every game may set them.
	await env.DB.prepare("UPDATE users SET role = 'admin', games = '*' WHERE id = 'ai-viewer'").run();
	const admin = await api("/settings/ai", {
		method: "PUT",
		token: null,
		headers: { cookie },
		body: { daily_messages: 7, daily_messages_per_member: 3 },
	});
	assert.equal(admin.status, 200);
	assert.equal(await getSetting(env.DB, AI_DAILY_MESSAGES), "7");
	await putSetting(env.DB, AI_DAILY_MESSAGES, null);
	await putSetting(env.DB, AI_DAILY_PER_MEMBER, null);
});

test("a bad AI limit is a 400 that says what to send", async () => {
	for (const body of [
		{},
		{ daily_messages: 5 },
		{ daily_messages: -1, daily_messages_per_member: 1 },
		{ daily_messages: 1.5, daily_messages_per_member: 1 },
		{ daily_messages: "10", daily_messages_per_member: 1 },
		{ daily_messages: 100001, daily_messages_per_member: 1 },
		{ daily_messages: 1, daily_messages_per_member: null },
	]) {
		const res = await api<Refusal>("/settings/ai", { method: "PUT", body });
		assert.equal(res.status, 400, JSON.stringify(body));
		assert.match(res.body.error, /whole number from 0 to 100000/);
	}
	assert.equal(await getSetting(env.DB, AI_DAILY_MESSAGES), null);
});

test("GET /settings/ai shows the limits and today's usage, the deployment's and the caller's", async () => {
	await env.DB.prepare("DELETE FROM ai_usage").run();
	const day = new Date().toISOString().slice(0, 10);
	const row = "INSERT INTO ai_usage (day, principal, messages, input, output) VALUES (?, ?, ?, ?, ?)";
	await env.DB.batch([
		env.DB.prepare(row).bind(day, "*", 12, 3400, 560),
		env.DB.prepare(row).bind(day, "admin_token", 5, 1000, 200),
		env.DB.prepare(row).bind("2000-01-01", "*", 99, 1, 1),
	]);
	const view = await api<AiView>("/settings/ai");
	assert.deepEqual(view.body.today, { messages: 12, input: 3400, output: 560 });
	assert.deepEqual(view.body.mine, { messages: 5, input: 1000, output: 200 });
	// Through an API token a member made, "mine" is the member's: the token's messages count against them.
	await env.DB.prepare(
		"INSERT INTO users (id, email, name, role, games, created_at) VALUES ('ai-maker', 'maker@example.test', 'Maker', 'owner', '*', 0)",
	).run();
	const token = "mw_aimaker_secret";
	const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("hex");
	await env.DB.prepare(
		"INSERT INTO api_tokens (id, hash, name, role, games, write, user_id, created_at) VALUES ('aimaker', ?, 'Maker', 'owner', '*', 1, 'ai-maker', 0)",
	)
		.bind(hash)
		.run();
	await env.DB.prepare(row).bind(day, "ai-maker", 2, 300, 40).run();
	const viaToken = await api<AiView>("/settings/ai", { token });
	assert.deepEqual(viaToken.body.mine, { messages: 2, input: 300, output: 40 });
	await env.DB.prepare("DELETE FROM ai_usage").run();
	const empty = await api<AiView>("/settings/ai");
	assert.deepEqual(empty.body.mine, { messages: 0, input: 0, output: 0 });
});

test("signing in, signing out and accepting an invite refuse another origin too", async () => {
	for (const path of ["/login", "/logout", "/invites/0123"])
		for (const headers of [
			{ origin: "https://evil.example" },
			{ origin: "null" },
			{ "sec-fetch-site": "same-site" },
			{ "sec-fetch-site": "cross-site" },
		] as Record<string, string>[]) {
			const reply = await api(path, { method: "POST", token: null, body: { token: "s3cret" }, headers });
			assert.equal(reply.status, 403, `${path} ${JSON.stringify(headers)}`);
			assert.equal(reply.headers.get("set-cookie"), null);
		}
	const own = { origin: "http://x", "sec-fetch-site": "same-origin" };
	assert.equal(
		(await api("/login", { method: "POST", token: null, body: { token: "s3cret" }, headers: own })).status,
		200,
	);
});

// --- chart answers kept for a few minutes

// A game with this many players, each with one session today.
async function gameWith(name: string, players: number) {
	const { body } = await api<Created>("/games", { method: "POST", body: { name } });
	await append(
		env.DB,
		body.id,
		Array.from({ length: players }, (_, i) => played(`kept-${i}`)),
	);
	return body.id;
}
const played = (install: string): EventRow => ({
	install_id: install,
	session_id: `s-${install}`,
	platform: "windows",
	runtime: "browser",
	version: "1.0.0",
	type: "session_start",
	name: null,
	status: null,
	value: null,
	item: null,
	currency: null,
	fields: null,
	detail: null,
	fp: null,
	country: null,
	ts: Date.parse(`${today}T00:00:00Z`),
	day: today,
});

test("a chart asked for again within minutes is answered without reading the game's events", async (t) => {
	const id = await gameWith("Kept answers", 60);
	const stored = edgeCache(t);
	const counted = countingStatements();
	const ask = async (path: string) => {
		const before = counted.sql.length;
		const res = await handle(
			new Request(`http://x/api/games/${id}${path}`, { headers: { authorization: "Bearer s3cret" } }),
			counted.env,
		);
		assert.equal(res.status, 200, path);
		assert.equal(res.headers.get("cache-control"), "no-store", "a browser keeps no copy");
		const events = counted.sql.slice(before).filter((sql) => /\bFROM (f|fi|ev|inst|act)\b/.test(sql)).length;
		return { body: await res.json<{ total?: number; current?: { active_installs: number } }>(), events };
	};
	const range = `from=${today}&to=${today}`;
	for (const path of [`/summary?${range}`, `/metrics/dau?${range}`]) {
		const first = await ask(path);
		assert.ok(first.events > 0, `${path} reads events the first time`);
		await append(env.DB, id, [played(`late-${path.slice(1, 4)}`)]);
		const again = await ask(path);
		assert.deepEqual(again, { body: first.body, events: 0 }, `${path} is kept`);
	}
	// Another question is another answer: a filter, and another breakdown.
	assert.ok((await ask(`/metrics/dau?${range}&platform=ios`)).events > 0);
	assert.ok((await ask(`/metrics/dau?${range}&dim=platform`)).events > 0);
	for (const res of stored.values()) assert.equal(res.headers.get("cache-control"), "public, max-age=300");
	// Who may ask is settled before an answer is looked up.
	assert.equal((await api(`/games/${id}/metrics/dau?${range}`, { token: null })).status, 401);
	// The reporting currency is part of the question, so a change of it shows at once.
	await putSetting(env.DB, CURRENCY_SETTING, "PLN");
	try {
		assert.ok((await ask(`/summary?${range}`)).events > 0);
	} finally {
		await putSetting(env.DB, CURRENCY_SETTING, null);
	}
});

test("a small game's charts are never kept, so its maker sees each event as it arrives", async (t) => {
	const id = await gameWith("Just starting", 3);
	const stored = edgeCache(t);
	const total = async () =>
		(await api<{ total: number }>(`/games/${id}/metrics/dau?from=${today}&to=${today}`)).body.total;
	assert.equal(await total(), 3);
	await append(env.DB, id, [played("newcomer")]);
	assert.equal(await total(), 4);
	assert.equal(stored.size, 0);
});
