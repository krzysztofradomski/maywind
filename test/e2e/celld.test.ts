// End to end on celld (github.com/denoland/celld): the built project run by `pnpm run dev:celld`'s script on a real
// `celld dev` node, talked to over HTTP as a browser and a game would. Skipped when celld is not on PATH or in
// .celld/bin (see doc/celld.md to install it), unless MAYWIND_REQUIRE_CELLD is "true", as on pull requests in CI.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import type { Summary } from "../../src/metrics.ts";
import type { Created } from "../worker.ts";

const TOKEN = "e2e-celld-token";
const PATH = [resolve(".celld/bin"), resolve("node_modules/.bin"), process.env.PATH].join(delimiter);
const hasCelld = (process.env.PATH ?? "")
	.split(delimiter)
	.concat(resolve(".celld/bin"))
	.some((dir) => existsSync(join(dir, "celld")));
const skip = hasCelld || process.env.MAYWIND_REQUIRE_CELLD === "true" ? false : "celld is not installed";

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
const admin = async <T = unknown>(path: string, { method = "GET", body }: { method?: string; body?: unknown } = {}) => {
	const res = await get(`/api${path}`, {
		method,
		body: body === undefined ? undefined : JSON.stringify(body),
		headers: { authorization: `Bearer ${TOKEN}` },
	});
	return { status: res.status, body: await res.json<T>() };
};

before(async () => {
	if (skip) return;
	// A copy of what the Worker is built from, so celld's local state (PROJECT/.celld/dev) starts empty and stays
	// out of the project.
	const dir = mkdtempSync(join(tmpdir(), "maywind-celld-e2e-"));
	// package.json: src/openapi.ts reads the version from it.
	for (const path of [
		"wrangler.jsonc",
		"package.json",
		"src",
		"sdk/wire.ts",
		"public",
		"migrations",
		"scripts/celld-dev.ts",
	])
		cpSync(path, join(dir, path), { recursive: true });
	writeFileSync(join(dir, ".dev.vars"), `ADMIN_TOKEN=${TOKEN}\n`);
	const port = await freePort();
	base = `http://127.0.0.1:${port}`;
	server = spawn(process.execPath, [resolve("scripts/celld.ts"), "dev", "--port", String(port), "--no-watch"], {
		cwd: dir,
		stdio: ["ignore", "pipe", "pipe"],
		env: { ...process.env, PATH, NO_COLOR: "1" },
		detached: true,
	});
	server.stdout?.on("data", (d) => {
		log += d;
	});
	server.stderr?.on("data", (d) => {
		log += d;
	});
	for (let i = 0; !log.includes("migrations applied:"); i++) {
		if (i > 600 || server.exitCode !== null) throw new Error(`celld dev did not start:\n${log.slice(-3000)}`);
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

test("the admin app is served with its content policy, on any path", { skip }, async () => {
	for (const path of ["/", "/some/deep/link"]) {
		const page = await get(path);
		assert.equal(page.status, 200, path);
		assert.match(await page.text(), /<div id="app"><\/div>/, `${path} is the admin app`);
		assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'self'/);
	}
	assert.equal((await get("/assets/main.js")).status, 200);
});

test("sign-in tries are limited per address without Cloudflare's rate limit binding", { skip }, async () => {
	// Each try also makes up a new cf-connecting-ip, which only Cloudflare may set: it must not reset the count.
	const guess = (address: string, i = 0) =>
		get("/api/login", {
			method: "POST",
			body: JSON.stringify({ token: "wrong" }),
			headers: { "x-forwarded-for": `10.0.0.1, ${address}`, "cf-connecting-ip": `203.0.113.${i}` },
		});
	const statuses: number[] = [];
	for (let i = 0; i < 12; i++) statuses.push((await guess("198.51.100.7", i)).status);
	assert.deepEqual(statuses, [...Array(10).fill(401), 429, 429]);
	assert.equal((await guess("198.51.100.8")).status, 401, "another address has its own tries");

	const login = await get("/api/login", { method: "POST", body: JSON.stringify({ token: TOKEN }) });
	assert.equal(login.status, 200);
	const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
	assert.equal((await get("/api/games", { headers: { cookie } })).status, 200);
	assert.equal((await get("/api/games")).status, 401);
});

test("a game's events land in D1 with the proxy's country, and its remote config comes back", { skip }, async () => {
	const { body: game } = await admin<Created>("/games", { method: "POST", body: { name: "On celld" } });
	const now = Date.now();
	const sent = await get("/v1/e", {
		method: "POST",
		headers: { "content-type": "text/plain", "x-client-country": "PL" },
		body: JSON.stringify({
			key: game.key,
			install: "install-celld-1",
			session: "session-celld-1",
			platform: "windows",
			runtime: "browser",
			version: "1.0.0",
			events: [
				{ type: "session_start", ts: now },
				{ type: "business", name: "pack", value: 2.5, currency: "USD", ts: now },
			],
		}),
	});
	assert.equal(sent.status, 204, await sent.text());
	const events = async (country: string) =>
		(await admin<Summary>(`/games/${game.id}/summary?country=${country}`)).body.current.events;
	assert.equal(await events("PL"), 2);
	assert.equal(await events("DE"), 0);

	assert.equal(
		(await admin(`/games/${game.id}/config`, { method: "PUT", body: { values: { speed: 2 }, expected_version: 0 } }))
			.status,
		200,
	);
	assert.deepEqual(await (await get(`/v1/c?k=${game.key}`)).json(), { v: 1, values: { speed: 2 }, experiments: [] });
});
