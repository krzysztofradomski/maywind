// Shared setup for the Worker's tests: the Worker runs in Node against local, in-memory D1 and KV from wrangler.
// Not a test file itself (the test command only runs *.test.ts).

import { readdirSync, readFileSync } from "node:fs";
import { after, before } from "node:test";
import { getPlatformProxy } from "wrangler";
import { DEMO_PARTS } from "../src/demo.ts";
import worker from "../src/index.ts";

export let proxy, env;
export const now = Date.now();
export const today = new Date(now).toISOString().slice(0, 10);

// One valid batch for game A; override the batch or its single event.
export const batch = (over = {}, ev = {}) => ({
	key: "pk_a",
	install: "install-0001",
	session: "session-0001",
	platform: "web",
	version: "1.0.0",
	events: [{ type: "progress", name: "level-1", status: "complete", ts: now, ...ev }],
	...over,
});
/**
 * Hands the Worker a request, as the runtime would. A test's plain Request stands in for the one Cloudflare
 * builds (which also carries the caller's country), hence the cast.
 */
export const handle = (req: Request, bindings: Env): Promise<Reply> => worker.fetch(req as any, bindings);
// A response whose JSON is loosely typed: each test asserts the shape it expects.
export type Reply = Omit<Response, "json"> & { json(): Promise<any> };
export const send = (path: string, init?: RequestInit) => handle(new Request(`http://x${path}`, init), env);
export const post = (body) =>
	send("/v1/e", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
export const count = async (project) =>
	(await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE project_id = ?").bind(project).first()).n;
type ApiInit = { method?: string; body?: unknown; token?: string | null; headers?: Record<string, string> };
// What comes back: the status, the parsed JSON (loosely typed, the tests assert its shape) and the headers.
export const api = async (path: string, { method = "GET", body, token = "s3cret", headers = {} }: ApiInit = {}) => {
	const res = await send(`/api${path}`, {
		method,
		body: body === undefined ? undefined : JSON.stringify(body),
		headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
	});
	return { status: res.status, body: await res.json(), headers: res.headers };
};

let rpcId = 0;
export async function mcp(method: string, params?: unknown, { token = "s3cret", headers = {} }: ApiInit = {}) {
	const res = await send("/mcp", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			...(token ? { authorization: `Bearer ${token}` } : {}),
			...headers,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
	});
	return { status: res.status, body: res.status === 202 ? null : await res.json() };
}
export const call = async (name, args) => (await mcp("tools/call", { name, arguments: args })).body.result;

// Boots the Worker's bindings with two games, A (key pk_a) and B (key pk_b).
//   seed: A gets one completed level from install-0001, which is in variant "fast" of the experiment speed_test;
//         B gets an error "only-in-B" and a custom event "b-secret". Tests use these to prove one game never sees another's rows.
//   demo: the demo game "Paper Kites" is loaded as well (its first and last parts: enough for every metric).
export function useWorker({ seed = false, demo = false } = {}) {
	before(async () => {
		proxy = await getPlatformProxy({ configPath: "wrangler.jsonc", persist: false });
		env = { ...proxy.env, ADMIN_TOKEN: "s3cret", INGEST_URL: "" };
		const sql = readdirSync("migrations")
			.sort()
			.map((f) => readFileSync(`migrations/${f}`, "utf8"))
			.join(";\n")
			.replace(/--.*$/gm, "");
		for (const stmt of sql
			.split(";")
			.map((s) => s.trim())
			.filter(Boolean))
			await env.DB.prepare(stmt).run();
		await env.DB.prepare(
			"INSERT INTO projects (id, name, created_at, public_key) VALUES ('A', 'Game A', 0, 'pk_a'), ('B', 'Game B', 0, 'pk_b')",
		).run();
		await env.KEYS.put("pk_a", "A");
		await env.KEYS.put("pk_b", "B");
		if (seed) {
			await post(batch({ ab: { speed_test: "fast" } }));
			await post(
				batch({ key: "pk_b", install: "install-000b" }, { type: "error", status: undefined, name: "only-in-B" }),
			);
			await post(batch({ key: "pk_b", install: "install-000b" }, { type: "design", name: "b-secret" }));
		}
		if (demo) for (const part of [0, DEMO_PARTS - 1]) await api("/demo", { method: "POST", body: { part } });
	});
	after(() => proxy?.dispose());
}
