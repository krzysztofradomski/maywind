// The admin JSON API and sign-in (src/api.ts), and the headers the admin page ships with.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Dashboard } from "../../admin/src/lib.ts";
import type { Experiment } from "../../src/config.ts";
import {
	api,
	batch,
	type Created,
	count,
	env,
	handle,
	post,
	type Refusal,
	type Rpc,
	send,
	useWorker,
} from "../worker.ts";

const dashboards = async (game: string) =>
	(await api<{ dashboards: Dashboard[] }>(`/games/${game}/dashboards`)).body.dashboards;

useWorker({ seed: true });

test("sign-in tries are limited per address", async () => {
	const guess = () =>
		api("/login", {
			method: "POST",
			token: null,
			body: { token: "wrong" },
			headers: { "cf-connecting-ip": "203.0.113.9" },
		});
	const statuses: number[] = [];
	for (let i = 0; i < 12; i++) statuses.push((await guess()).status);
	assert.deepEqual([...new Set(statuses)], [401, 429]);
	assert.equal(statuses.filter((s) => s === 401).length, 10);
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
	assert.equal((await api("/games", { token: null, headers: { cookie: "mw_session=forged" } })).status, 401);
	// a cookie older than 30 days is refused even if the browser kept it
	const old = String(Date.now() - 31 * 86400000);
	assert.equal(
		(
			await api("/games", {
				token: null,
				headers: { cookie: `mw_session=${old}.${cookie.split(";")[0].split(".")[1]}` },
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

test("signing out clears the cookie, Basic auth carries the token, and a body that is not JSON is refused", async () => {
	const out = await api("/logout", { method: "POST", token: null });
	assert.match(out.headers.get("set-cookie") ?? "", /mw_session=;.*Max-Age=0/);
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

test("on the public demo's address anyone can read the demo game, and nothing else", async () => {
	await env.DB.prepare(
		"INSERT INTO projects (id, name, created_at, public_key) VALUES ('demo', 'Paper Kites (demo)', 0, 'pk_demo')",
	).run();
	await env.KEYS.put("pk_demo", "demo");
	assert.equal((await post(batch({ key: "pk_demo", install: "install-demo1" }))).status, 204);
	const open: Env = { ...env, DEMO_HOST: "demo.x" };
	const visit = (path: string, init?: RequestInit) => handle(new Request(`http://demo.x${path}`, init), open);
	const asOwner = { authorization: "Bearer s3cret" };

	const me = await visit("/api/me");
	assert.equal(me.status, 200);
	assert.deepEqual(await me.json(), { ok: true, viewer: true, demo_id: "demo" });
	const list = await (await visit("/api/games")).json<{ games: { id: string }[] }>();
	assert.deepEqual(
		list.games.map((g) => g.id),
		["demo"],
		"other games are not even named",
	);
	for (const path of ["", "/summary", "/metrics/dau", "/metrics/dau?dim=platform", "/live", "/dashboards"])
		assert.equal((await visit(`/api/games/demo${path}`)).status, 200, path);
	const summary = await (await visit("/api/games/demo/summary")).json<{ current: { events: number } }>();
	assert.equal(summary.current.events, 1);

	// Another game, or a part of the demo a visitor has no use for, with or without the owner's token.
	for (const path of [
		"/api/games/A",
		"/api/games/A/summary",
		"/api/games/B/metrics/top_errors",
		"/api/games/A/dashboards",
		"/api/games/demo/../A/summary",
		"/api/games/demo/config",
		"/api/games/demo/experiments",
		"/api/nowhere",
	]) {
		for (const headers of [{}, asOwner]) {
			const res = await visit(path, { headers });
			assert.equal(res.status, 403, path);
			assert.doesNotMatch(await res.text(), /Game A|Game B|only-in-B/, path);
		}
	}

	// Nothing can be changed, not even by the owner: this address never looks at a token.
	const writes: [string, string, unknown?][] = [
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
	assert.equal((await api<{ name: string }>("/games/demo")).body.name, "Paper Kites (demo)", "the demo is as it was");
	assert.deepEqual(await dashboards("demo"), []);

	// The demo takes no events from outside once it is public, on either address.
	const event = JSON.stringify(batch({ key: "pk_demo", install: "install-demo2" }));
	for (const host of ["demo.x", "x"])
		assert.equal((await handle(new Request(`http://${host}/v1/e`, { method: "POST", body: event }), open)).status, 403);
	assert.equal(await count("demo"), 1);

	// On the admin's own address a visitor still has to sign in, and the owner works as before.
	assert.equal((await handle(new Request("http://x/api/games/demo/summary"), open)).status, 401);
	assert.equal((await handle(new Request("http://x/api/games", { headers: asOwner }), open)).status, 200);
	// A deployment that names no demo address serves no one without a token.
	assert.equal((await handle(new Request("http://demo.x/api/games/demo/summary"), env)).status, 401);
});

test("the public demo limits how much one address can ask for, and only there", async () => {
	const asked: string[] = [];
	let allow = true;
	const counting = {
		limit: async ({ key }: { key: string }) => {
			asked.push(key);
			return { success: allow };
		},
	};
	const open: Env = { ...env, DEMO_HOST: "demo.x", VISITOR_LIMITER: counting };
	const visit = (path: string, host = "demo.x") =>
		handle(new Request(`http://${host}${path}`, { headers: { "cf-connecting-ip": "203.0.113.7" } }), open);

	assert.equal((await visit("/api/me")).status, 200);
	assert.deepEqual(asked, ["203.0.113.7"], "counted per address, which is never stored");
	allow = false;
	const refused = await visit("/api/games/demo/summary");
	assert.equal(refused.status, 429);
	assert.match((await refused.json<{ error: string }>()).error, /Too many requests.*Wait a minute/);
	assert.equal(
		(await visit("/api/games/A/summary")).status,
		403,
		"what is never served is refused before it is counted",
	);
	assert.equal(asked.length, 2);

	// The admin's own address is not counted against visitors' allowance.
	assert.equal((await visit("/api/games/demo/summary", "x")).status, 401);
	assert.equal(asked.length, 2);
});
