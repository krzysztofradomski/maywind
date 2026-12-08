// End to end: the built project served by `wrangler dev` (the real Workers runtime, static files, bindings and the
// settings in wrangler.jsonc), talked to over HTTP as a browser, a game and an AI agent would.

import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Game } from "../../admin/src/lib.ts";
import { MAX_BODY_BYTES } from "../../sdk/wire.ts";
import type { Summary, TableResult } from "../../src/metrics.ts";
import type { Created, Rpc, ToolResult } from "../worker.ts";

const TOKEN = "e2e-token";
let server: ChildProcess | undefined,
	base = "",
	log = "";

const freePort = () =>
	new Promise<number>((done) => {
		const s = createServer().listen(0, "127.0.0.1", () => {
			const { port } = s.address() as import("node:net").AddressInfo;
			s.close(() => done(port));
		});
	});

const get = (path: string, init?: RequestInit) => fetch(`${base}${path}`, { redirect: "manual", ...init });
// The admin API as the token holder. T is the shape of the JSON the test goes on to read.
const admin = async <T = unknown>(path: string, { method = "GET", body }: { method?: string; body?: unknown } = {}) => {
	const res = await get(`/api${path}`, {
		method,
		body: body === undefined ? undefined : JSON.stringify(body),
		headers: { authorization: `Bearer ${TOKEN}` },
	});
	return { status: res.status, body: await res.json<T>() };
};

before(async () => {
	const state = mkdtempSync(join(tmpdir(), "maywind-e2e-"));
	const vars = join(state, "vars");
	writeFileSync(vars, `ADMIN_TOKEN=${TOKEN}\n`);
	const [port, inspector] = [await freePort(), await freePort()];
	base = `http://127.0.0.1:${port}`;
	execFileSync("pnpm", ["exec", "wrangler", "d1", "migrations", "apply", "DB", "--local", "--persist-to", state], {
		stdio: "pipe",
		env: { ...process.env, CI: "1" },
	});
	server = spawn(
		"pnpm",
		[
			"exec",
			"wrangler",
			"dev",
			// Remote bindings off: Workers AI would need a Cloudflare login, and the stack runs without it.
			"--local",
			"--port",
			String(port),
			"--inspector-port",
			String(inspector),
			"--ip",
			"127.0.0.1",
			"--persist-to",
			state,
			"--env-file",
			vars,
			"--show-interactive-dev-session=false",
		],
		{ stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" }, detached: true },
	);
	server.stdout?.on("data", (d) => {
		log += d;
	});
	server.stderr?.on("data", (d) => {
		log += d;
	});
	for (let i = 0; ; i++) {
		if (
			await fetch(`${base}/api/me`).then(
				(r) => r.status === 401,
				() => false,
			)
		)
			break;
		if (i > 300 || server.exitCode !== null) throw new Error(`wrangler dev did not start:\n${log.slice(-2000)}`);
		await new Promise((r) => setTimeout(r, 200));
	}
});
after(() => {
	if (server?.pid) {
		try {
			process.kill(-server.pid, "SIGTERM");
		} catch {
			/* already gone */
		}
	}
});

test("the admin app is served with its content policy, on any path, and its files load", async () => {
	for (const path of ["/", "/some/deep/link"]) {
		const page = await get(path);
		assert.equal(page.status, 200, path);
		assert.match(await page.text(), /<div id="app"><\/div>/, `${path} is the admin app`);
		const csp = page.headers.get("content-security-policy") ?? "";
		assert.match(csp, /default-src 'self'/, `${path} carries the policy`);
		assert.match(csp, /script-src 'self'(;|$)/);
		assert.equal(page.headers.get("x-frame-options"), "DENY");
		assert.equal(page.headers.get("x-content-type-options"), "nosniff");
		assert.equal(page.headers.get("referrer-policy"), "no-referrer");
	}
	for (const [path, type] of [
		["/assets/main.js", /javascript/],
		["/assets/main.css", /css/],
		["/theme.js", /javascript/],
		["/sdk/maywind.js", /javascript/],
		["/sdk/maywind.d.ts", /./],
	] as [string, RegExp][]) {
		const res = await get(path);
		assert.equal(res.status, 200, path);
		assert.match(res.headers.get("content-type") ?? "", type, path);
	}
	const example = await get("/example/");
	assert.equal(example.status, 200);
	assert.match(example.headers.get("content-security-policy") ?? "", /script-src 'self'/, "the example page too");
	assert.match(await example.text(), /<script type="module" src="main\.js">/);
	assert.match((await get("/example/main.js")).headers.get("content-type") ?? "", /javascript/);
	assert.equal(example.headers.get("x-frame-options"), "DENY");
});

test("status: private until Settings makes it public, then its page, script and JSON are served with the heartbeat's checks", async () => {
	// Private: the Worker answers (not the admin app's catch-all page).
	for (const path of ["/status.json", "/status/", "/status/main.js"]) assert.equal((await get(path)).status, 404, path);
	assert.equal((await admin("/settings/status_page", { method: "PUT", body: { public: true } })).status, 200);
	try {
		const ran = await admin<{ ran: { name: string; ok: boolean }[] }>("/jobs/run", {
			method: "POST",
			body: { job: "status" },
		});
		assert.deepEqual(
			ran.body.ran.map((r) => [r.name, r.ok]),
			[["status", true]],
		);
		const page = await get("/status/");
		assert.equal(page.status, 200);
		assert.match(await page.text(), /<script type="module" src="main\.js"><\/script>/);
		assert.match(page.headers.get("content-security-policy") ?? "", /script-src 'self'(;|$)/);
		assert.equal(page.headers.get("x-frame-options"), "DENY");
		assert.match((await get("/status/main.js")).headers.get("content-type") ?? "", /javascript/);
		const json = await get("/status.json");
		assert.equal(json.status, 200);
		assert.equal(json.headers.get("cache-control"), "public, max-age=60");
		const status = await json.json<{ components: { name: string; now: string }[]; notes: unknown[] }>();
		assert.deepEqual(
			status.components.map((c) => [c.name, c.now]),
			[
				["intake", "up"],
				["config", "up"],
				["admin", "up"],
				["jobs", "up"],
				// wrangler.jsonc has the Workers AI binding, and the heartbeat reports a binding by its presence (it
				// never runs the model), so it shows even under `wrangler dev --local`.
				["ai", "up"],
			],
		);
	} finally {
		await admin("/settings/status_page", { method: "PUT", body: { public: false } });
	}
	assert.equal((await get("/status.json")).status, 404);
});

test("the admin API turns away strangers and lets the token holder in, by header or by cookie", async () => {
	assert.equal((await get("/api/games")).status, 401);
	assert.equal((await get("/api/games", { headers: { authorization: "Bearer wrong" } })).status, 401);
	assert.equal((await admin("/me")).status, 200);
	const login = await get("/api/login", { method: "POST", body: JSON.stringify({ token: TOKEN }) });
	assert.equal(login.status, 200);
	const cookie = login.headers.get("set-cookie") ?? "";
	assert.match(cookie, /^mw_session=\d+\.[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=2592000$/);
	assert.equal((await get("/api/games", { headers: { cookie: cookie.split(";")[0] } })).status, 200);
	assert.equal(
		(
			await get("/api/games", {
				method: "POST",
				body: "{}",
				headers: { cookie: cookie.split(";")[0], origin: "https://evil.example" },
			})
		).status,
		403,
		"a write from another site is refused",
	);
	assert.equal((await get("/api/login", { method: "POST", body: JSON.stringify({ token: "guess" }) })).status, 401);
});

test("a game's events travel from the public endpoint into its numbers, and its remote config comes back", async () => {
	const { body: game } = await admin<Created>("/games", { method: "POST", body: { name: "End to End" } });
	const now = Date.now();
	const send = (events: object[], origin = "https://some-game.example") =>
		get("/v1/e", {
			method: "POST",
			headers: { "content-type": "text/plain", origin },
			body: JSON.stringify({
				key: game.key,
				install: "install-e2e-1",
				session: "session-e2e-1",
				platform: "windows",
				runtime: "browser",
				version: "1.0.0",
				events,
			}),
		});

	const preflight = await get("/v1/e", {
		method: "OPTIONS",
		headers: { origin: "https://some-game.example", "access-control-request-method": "POST" },
	});
	assert.equal(preflight.status, 204);
	assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

	const ok = await send([
		{ type: "session_start", ts: now },
		{ type: "progress", name: "level-1", status: "complete", ts: now },
		{ type: "business", name: "pack", value: 2.5, currency: "USD", ts: now },
	]);
	assert.equal(ok.status, 204);
	assert.equal(ok.headers.get("access-control-allow-origin"), "*", "games on any origin may send");
	const bad = await send([{ type: "resource", name: "coins", status: "source", value: 0, ts: now }]);
	assert.equal(bad.status, 400);
	assert.deepEqual(await bad.json(), { error: "resource needs a value > 0" });
	assert.equal(
		(
			await get("/v1/e", {
				method: "POST",
				body: JSON.stringify({
					key: "pk_nobody",
					install: "install-e2e-1",
					session: "session-e2e-1",
					platform: "windows",
					runtime: "browser",
					version: "1",
					events: [{ type: "session_start", ts: now }],
				}),
			})
		).status,
		403,
	);
	assert.equal((await get("/v1/e", { method: "POST", body: "x".repeat(MAX_BODY_BYTES + 1) })).status, 413);
	assert.equal((await get("/v1/e")).status, 405);

	const { body: summary } = await admin<Summary>(`/games/${game.id}/summary`);
	assert.deepEqual(
		[summary.current.events, summary.current.active_installs, summary.current.revenue, summary.currency],
		[3, 1, 2.5, "USD"],
	);
	const { body: funnel } = await admin<TableResult>(`/games/${game.id}/metrics/funnel`);
	assert.deepEqual(
		funnel.rows.map((r) => [r.stage, r.reached, r.completed]),
		[["level-1", 1, 1]],
	);
	const { body: stored } = await admin<Game>(`/games/${game.id}`);
	assert.equal(stored.meta.installs, 1);

	assert.equal(
		(await admin(`/games/${game.id}/config`, { method: "PUT", body: { values: { speed: 2 }, expected_version: 0 } }))
			.status,
		200,
	);
	const config = await get(`/v1/c?k=${game.key}`);
	assert.deepEqual(await config.json(), { v: 1, values: { speed: 2 }, experiments: [] });
	assert.match(config.headers.get("cache-control") ?? "", /max-age=60/);

	assert.equal((await admin(`/games/${game.id}`, { method: "DELETE", body: { confirm: "End to End" } })).status, 200);
	assert.equal((await admin(`/games/${game.id}`)).status, 404);
});

test("the demo game loads through the API and an AI agent can ask about it over MCP", async () => {
	for (let part = 0, done = false; !done; part++)
		({ done } = (await admin<{ done: boolean }>("/demo", { method: "POST", body: { part } })).body);
	const rpc = async <T>(method: string, params = {}) =>
		await (
			await get("/mcp", {
				method: "POST",
				headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
			})
		).json<Rpc<T>>();
	assert.equal((await get("/mcp", { method: "POST", body: "{}" })).status, 401);
	const hello = await rpc<{ serverInfo: { name: string } }>("initialize", { protocolVersion: "2025-06-18" });
	assert.equal(hello.result.serverInfo.name, "maywind");
	assert.equal((await rpc<{ tools: unknown[] }>("tools/list")).result.tools.length, 8);
	type Report = { totals: Summary["current"]; funnel: unknown[]; findings: unknown[] };
	const report = (
		await rpc<ToolResult<Report>>("tools/call", { name: "get_game_report", arguments: { game: "demo", days: 30 } })
	).result.structuredContent;
	const { body: summary } = await admin<Summary>("/games/demo/summary");
	assert.deepEqual(report.totals, summary.current, "the agent and the admin read the same numbers");
	assert.ok(report.totals.active_installs > 500 && report.funnel.length >= 10 && report.findings.length >= 1);
});
