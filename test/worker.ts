// Shared setup for the Worker's tests: the Worker runs in Node against local, in-memory D1 and KV from wrangler.
// Not a test file itself (the test command only runs *.test.ts).

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, type TestContext } from "node:test";
import { getPlatformProxy } from "wrangler";
import { DEMO_PARTS } from "../src/demo.ts";
import worker from "../src/index.ts";

// The local stand-in for Cloudflare's runtime that holds the bindings: dispose of it after the tests.
export type Platform = Awaited<ReturnType<typeof getPlatformProxy<Env>>>;
export let proxy: Platform;
export let env: Env;
export const now = Date.now();
export const today = new Date(now).toISOString().slice(0, 10);

// One valid batch for game A; override the batch or its single event.
export const batch = (over: Record<string, unknown> = {}, ev: Record<string, unknown> = {}) => ({
	key: "pk_a",
	install: "install-0001",
	session: "session-0001",
	platform: "windows",
	runtime: "browser",
	version: "1.0.0",
	events: [{ type: "progress", name: "level-1", status: "complete", ts: now, ...ev }],
	...over,
});
// Hands the Worker a request, as the runtime would. A test's plain Request stands in for the one Cloudflare
// builds (which also says which country the caller is in), hence the cast.
export const handle = (req: Request, bindings: Env): Promise<Response> =>
	worker.fetch(req as Request<unknown, IncomingRequestCfProperties>, bindings);
export const send = (path: string, init?: RequestInit) => handle(new Request(`http://x${path}`, init), env);
export const post = (body: unknown) =>
	send("/v1/e", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
export const count = async (project: string) =>
	(await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE project_id = ?").bind(project).first<{ n: number }>())
		?.n ?? 0;

// One row from the test database. The test fails here if there is none, so callers never handle null.
export async function oneRow<T = Record<string, unknown>>(sql: string, ...values: unknown[]): Promise<T> {
	const found = await env.DB.prepare(sql)
		.bind(...values)
		.first<T>();
	assert.ok(found, `no row for: ${sql}`);
	return found;
}

// The bindings with a D1 that counts the statements prepared on it, for a query budget: D1 runs at most 50 queries
// per Worker invocation on Workers Free (1000 on Paid), and each statement of a batch counts.
// sql holds each statement's text, in order.
export function countingStatements(): { env: Env; count: () => number; sql: string[] } {
	const sql: string[] = [];
	const DB = new Proxy(env.DB, {
		get(target, key) {
			if (key === "prepare")
				return (text: string) => {
					sql.push(text);
					return target.prepare(text);
				};
			const value: unknown = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return { env: { ...env, DB }, count: () => sql.length, sql };
}

// The bindings with a D1 that counts the queries run on it, as the job runner's budget does (src/jobs.ts): each
// statement run on its own is one, and a batch is one however many statements it holds.
export function countingQueries(): { env: Env; count: () => number } {
	let queries = 0;
	const RUNS = new Set<PropertyKey>(["first", "all", "run", "raw"]);
	const counted = (statement: D1PreparedStatement): D1PreparedStatement =>
		new Proxy(statement, {
			get(target, key) {
				const value: unknown = Reflect.get(target, key);
				if (typeof value !== "function") return value;
				if (key === "bind") return (...values: unknown[]) => counted(target.bind(...values));
				if (RUNS.has(key)) queries++;
				return value.bind(target);
			},
		});
	const DB = new Proxy(env.DB, {
		get(target, key) {
			if (key === "prepare") return (text: string) => counted(target.prepare(text));
			if (key === "batch") queries++;
			const value: unknown = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return { env: { ...env, DB }, count: () => queries };
}

// The Cache API as caches.default holds it on Workers: a response per URL. Node has none, so the test puts this one in
// place (Object.assign) and takes it away again.
export function edgeCache(t: TestContext) {
	const stored = new Map<string, Response>();
	const keyOf = (key: RequestInfo | URL) => (key instanceof Request ? key.url : String(key));
	const cache = {
		match: async (key: RequestInfo | URL) => stored.get(keyOf(key))?.clone(),
		put: async (key: RequestInfo | URL, res: Response) => {
			stored.set(keyOf(key), res.clone());
		},
		delete: async (key: RequestInfo | URL) => stored.delete(keyOf(key)),
	};
	Object.assign(globalThis, { caches: { default: cache } });
	t.after(() => Reflect.deleteProperty(globalThis, "caches"));
	return stored;
}

type Init = { method?: string; body?: unknown; token?: string | null; headers?: Record<string, string> };
// The admin API as the token holder. T is the shape of the JSON the test goes on to read.
export const api = async <T = unknown>(
	path: string,
	{ method = "GET", body, token = "s3cret", headers = {} }: Init = {},
) => {
	const res = await send(`/api${path}`, {
		method,
		body: body === undefined ? undefined : JSON.stringify(body),
		headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
	});
	return { status: res.status, body: await res.json<T>(), headers: res.headers };
};
// What GET /v1/c serves to a game: the config's version and values, and the experiments now running.
export type Served = { v: number; values: Record<string, unknown>; experiments: { id: string; variants: unknown[] }[] };
// What creating a game answers with.
export type Created = { id: string; key: string; name: string };
// What a refused request answers with.
export type Refusal = { error: string };

// One JSON-RPC reply from the MCP server: a result, or an error with its code.
export type Rpc<T> = { id: number; result: T; error?: { code: number; message: string } };
// What a tool call returns: text for the agent, and the same content as data (S).
export type ToolResult<S = Record<string, unknown>> = {
	content: { type: string; text: string }[];
	structuredContent: S;
	isError?: boolean;
};

let rpcId = 0;
export async function mcp<T = unknown>(
	method: string,
	params?: unknown,
	{ token = "s3cret", headers = {} }: Init = {},
) {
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
	return { status: res.status, body: await res.json<Rpc<T>>() };
}
export const call = async <S = Record<string, unknown>>(name: string, args: Record<string, unknown>) =>
	(await mcp<ToolResult<S>>("tools/call", { name, arguments: args })).body.result;

// The bindings from wrangler.jsonc, local and in memory, with the test token. Workers AI only runs on Cloudflare, so
// its binding would need a Cloudflare login: tests run without it, as a deployment without the binding does, and a
// test that needs the agent puts a fake env.AI in place.
export async function localBindings(token = "s3cret") {
	const local = await getPlatformProxy<Env>({ configPath: "wrangler.jsonc", persist: false, remoteBindings: false });
	const bindings: Env = { ...local.env, ADMIN_TOKEN: token, INGEST_URL: "" };
	// With remote bindings off the proxy still hands out an AI stub that can't run anything: drop it.
	Reflect.deleteProperty(bindings, "AI");
	return { proxy: local, env: bindings };
}

// Boots the Worker's bindings with two games, A (key pk_a) and B (key pk_b).
//   seed: A gets one completed level from install-0001, which is in variant "fast" of the experiment speed_test;
//         B gets an error "only-in-B" and a custom event "b-secret". Tests use these to prove one game never sees another's rows.
//   demo: the demo game "Paper Kites" is loaded as well (its first and last parts: enough for every metric).
export function useWorker({ seed = false, demo = false } = {}) {
	before(async () => {
		({ proxy, env } = await localBindings());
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
