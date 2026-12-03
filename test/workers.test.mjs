// Runs the Worker handlers in Node against local (in-memory) D1 and KV from wrangler.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { getPlatformProxy } from "wrangler";
import ingest from "../src/ingest.ts";
import { validate, MAX_BODY_BYTES, MAX_EVENTS } from "../src/validate.ts";
import dashboard from "../src/dashboard.ts";
import { projectQuery } from "../src/db.ts";

let proxy, env;
const now = Date.now();
const batch = (over = {}, ev = {}) => ({
  key: "pk_a", install: "install-0001", session: "session-0001", platform: "web", version: "1.0.0",
  events: [{ type: "progress", name: "level-1", status: "complete", ts: now, ...ev }], ...over,
});
const post = (body) => ingest.fetch(new Request("http://x/v1/e", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }), env, proxy.ctx);
const count = async (project) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE project_id = ?").bind(project).first()).n;

before(async () => {
  proxy = await getPlatformProxy({ configPath: "wrangler.ingest.jsonc", persist: false });
  env = proxy.env;
  const sql = readdirSync("migrations").sort().map((f) => readFileSync(`migrations/${f}`, "utf8")).join(";\n").replace(/--.*$/gm, "");
  for (const stmt of sql.split(";").map((s) => s.trim()).filter(Boolean)) await env.DB.prepare(stmt).run();
  await env.DB.prepare("INSERT INTO projects (id, name, created_at) VALUES ('A', 'Game A', 0), ('B', 'Game B', 0)").run();
  await env.KEYS.put("pk_a", "A");
  await env.KEYS.put("pk_b", "B");
});
after(() => proxy?.dispose());

// --- payload validation

test("validate accepts a good batch and derives the UTC day", () => {
  const b = validate(batch({}, { ts: Date.UTC(2026, 11, 2, 23, 59) }), Date.UTC(2026, 11, 3));
  assert.equal(typeof b, "object");
  assert.equal(b.rows[0].day, "2026-12-02");
  assert.equal(b.rows[0].status, "complete");
});

test("validate rejects bad payloads", () => {
  const bad = [
    null, [], "x",
    batch({ platform: "xbox" }),
    batch({ install: "short" }),
    batch({ install: "has spaces in it" }),
    batch({ version: "" }),
    batch({ events: [] }),
    batch({ events: Array(MAX_EVENTS + 1).fill(batch().events[0]) }),
    batch({}, { type: "purchase" }),
    batch({}, { ts: now - 31 * 86400000 }),
    batch({}, { ts: now + 2 * 3600000 }),
    batch({}, { ts: "yesterday" }),
    batch({}, { name: undefined }),
    batch({}, { name: "has spaces" }),
    batch({}, { status: "maybe" }),
    batch({}, { value: "10" }),
    batch({}, { type: "error", name: "" }),
  ];
  for (const b of bad) assert.equal(typeof validate(b, now), "string", JSON.stringify(b));
});

test("validate keeps only known fields", () => {
  const b = validate(batch({ ip: "1.2.3.4" }, { type: "design", name: "shop:buy", value: 5, userAgent: "x" }), now);
  assert.deepEqual(Object.keys(b.rows[0]).sort(), ["day", "install_id", "name", "platform", "session_id", "status", "ts", "type", "value", "version"]);
});

test("ingest answers CORS preflight and rejects other routes and methods", async () => {
  const pre = await ingest.fetch(new Request("http://x/v1/e", { method: "OPTIONS" }), env, proxy.ctx);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");
  assert.equal((await ingest.fetch(new Request("http://x/v1/e"), env, proxy.ctx)).status, 405);
  assert.equal((await ingest.fetch(new Request("http://x/collect", { method: "POST" }), env, proxy.ctx)).status, 404);
});

test("ingest rejects invalid json and oversized bodies without writing", async () => {
  const before = await count("A");
  assert.equal((await post("{nope")).status, 400);
  assert.equal((await post(batch({}, { type: "nope" }))).status, 400);
  const huge = JSON.stringify(batch({ pad: "x".repeat(MAX_BODY_BYTES) }));
  assert.equal((await post(huge)).status, 413);
  // a streamed body with no content-length is capped too
  const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(huge)); c.close(); } });
  const res = await ingest.fetch(new Request("http://x/v1/e", { method: "POST", body: stream, duplex: "half" }), env, proxy.ctx);
  assert.equal(res.status, 413);
  assert.equal(await count("A"), before);
});

// --- key lookup

test("a known key writes rows under its project", async () => {
  const before = await count("A");
  const res = await post(batch());
  assert.equal(res.status, 204);
  assert.equal(await count("A"), before + 1);
  assert.equal(await count("B"), 0);
});

test("an unknown key is rejected and writes nothing", async () => {
  const total = (await env.DB.prepare("SELECT COUNT(*) AS n FROM events").first()).n;
  assert.equal((await post(batch({ key: "pk_missing" }))).status, 403);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM events").first()).n, total);
});

test("the project comes from the key, not the payload", async () => {
  assert.equal((await post(batch({ key: "pk_b", project_id: "A" }, { type: "error", name: "only-in-B" }))).status, 204);
  const row = await env.DB.prepare("SELECT project_id FROM events WHERE name = 'only-in-B'").first();
  assert.equal(row.project_id, "B");
});

// --- tenant isolation

test("projectQuery only sees the given project's rows", async () => {
  await post(batch({ key: "pk_b" }, { type: "design", name: "b-secret" }));
  const [a] = await projectQuery(env.DB, "A", "SELECT COUNT(*) AS n FROM ev");
  assert.equal(a.n, await count("A"));
  // even asking for the other project explicitly returns nothing
  const [leak] = await projectQuery(env.DB, "A", "SELECT COUNT(*) AS n FROM ev WHERE project_id = ?2", "B");
  assert.equal(leak.n, 0);
  const viaCte = await projectQuery(env.DB, "A", "WITH x AS (SELECT name FROM ev) SELECT name FROM x WHERE name = 'b-secret'");
  assert.equal(viaCte.length, 0);
  const [p] = await projectQuery(env.DB, "A", "SELECT id FROM project");
  assert.equal(p.id, "A");
});

test("projectQuery refuses to name real tables", async () => {
  for (const sql of [
    "SELECT * FROM events",
    "SELECT * FROM main.\"events\"",
    "SELECT * FROM projects",
    "SELECT * FROM sqlite_master",
    "SELECT 1; DELETE FROM ev",
    "PRAGMA table_info(ev)",
  ]) await assert.rejects(projectQuery(env.DB, "A", sql), /views, not tables/, sql);
  await assert.rejects(projectQuery(env.DB, "", "SELECT 1"), /projectId is required/);
});

test("dashboard requires the admin token and shows only its project", async () => {
  const denv = { DB: env.DB, KEYS: env.KEYS, INGEST_URL: "http://in.test", ADMIN_TOKEN: "s3cret" };
  const get = (path, password) => dashboard.fetch(new Request(`http://x${path}`, {
    headers: password === undefined ? {} : { authorization: "Basic " + btoa(`admin:${password}`) },
  }), denv, proxy.ctx);
  assert.equal((await get("/p/A")).status, 401);
  assert.equal((await get("/p/A", "wrong")).status, 401);
  const res = await get("/p/A", "s3cret");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Game A/);
  assert.match(html, /level-1/);
  assert.doesNotMatch(html, /b-secret|only-in-B/);
  assert.equal((await get("/p/nope", "s3cret")).status, 404);
  assert.match(await (await get("/", "s3cret")).text(), /Game B/);
});

// --- MCP server

const denv = () => ({ DB: env.DB, KEYS: env.KEYS, INGEST_URL: "http://in.test", ADMIN_TOKEN: "s3cret" });
let rpcId = 0;
async function mcp(method, params, { token = "s3cret", headers = {} } = {}) {
  const res = await dashboard.fetch(new Request("http://x/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  }), denv(), proxy.ctx);
  return { status: res.status, body: res.status === 202 ? null : await res.json() };
}
const call = async (name, args) => (await mcp("tools/call", { name, arguments: args })).body.result;

test("mcp needs the admin token as a Bearer token", async () => {
  assert.equal((await mcp("tools/list", {}, { token: null })).status, 401);
  assert.equal((await mcp("tools/list", {}, { token: "wrong" })).status, 401);
  assert.equal((await mcp("tools/list", {}, { headers: { origin: "https://evil.example" } })).status, 403);
});

test("mcp initialize negotiates a version and lists job-shaped tools", async () => {
  const init = (await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })).body.result;
  assert.equal(init.protocolVersion, "2025-06-18");
  assert.ok(init.capabilities.tools);
  assert.equal((await mcp("initialize", { protocolVersion: "1999-01-01" })).body.result.protocolVersion, "2025-11-25");
  const notified = await dashboard.fetch(new Request("http://x/mcp", { method: "POST", headers: { authorization: "Bearer s3cret" }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }), denv(), proxy.ctx);
  assert.equal(notified.status, 202);

  const { tools } = (await mcp("tools/list", {})).body.result;
  assert.deepEqual(tools.map((t) => t.name), ["list_games", "get_game_report", "search_errors", "get_event_breakdown", "set_up_game"]);
  for (const t of tools) {
    assert.match(t.description, /NOT for/, `${t.name} says when not to use it`);
    assert.equal(t.inputSchema.type, "object");
  }
  assert.equal(tools.find((t) => t.name === "set_up_game").annotations.readOnlyHint, false);
  assert.ok(tools.filter((t) => t.name !== "set_up_game").every((t) => t.annotations.readOnlyHint));
});

test("mcp report finds a game by name and never shows another game's data", async () => {
  const r = await call("get_game_report", { game: "game a", days: 7 });
  assert.ok(!r.isError, r.content?.[0]?.text);
  assert.equal(r.structuredContent.game.id, "A");
  assert.ok(r.structuredContent.funnel.some((s) => s.stage === "level-1"));
  assert.doesNotMatch(r.content[0].text, /b-secret|only-in-B/);
  assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent);
});

test("mcp errors tell the agent what to do next", async () => {
  const unknown = await call("get_game_report", { game: "Space Game" });
  assert.equal(unknown.isError, true);
  assert.match(unknown.content[0].text, /Known games: .*Game A \(A\)/);
  const days = await call("get_game_report", { game: "A", days: "a week" });
  assert.match(days.content[0].text, /whole number from 1 to 365.*Example/);
  const platform = await call("search_errors", { game: "A", platform: "switch" });
  assert.match(platform.content[0].text, /web, ios, android, steam/);
  const event = await call("get_event_breakdown", { game: "B", name: "nope" });
  assert.match(event.content[0].text, /names that exist: b-secret/);
  const invented = await call("search_errors", { game_id: "A", query: "x" });
  assert.match(invented.content[0].text, /Unknown arguments "game_id", "query". search_errors takes: game, text, days, platform, version/);
  const missing = await mcp("tools/call", { name: "drop_tables", arguments: {} });
  assert.equal(missing.body.error.code, -32602);
});

test("mcp search_errors and get_event_breakdown filter by text and prefix", async () => {
  const errs = (await call("search_errors", { game: "B", text: "ONLY" })).structuredContent;
  assert.deepEqual(errs.errors.map((e) => e.message), ["only-in-B"]);
  assert.equal((await call("search_errors", { game: "B", text: "zzz" })).structuredContent.errors.length, 0);
  const ev = (await call("get_event_breakdown", { game: "B", name: "b-*", group_by: "platform" })).structuredContent;
  assert.deepEqual(ev.rows.map((r) => [r.name, r.bucket]), [["b-secret", "web"]]);
});

test("mcp set_up_game is idempotent and the new key can ingest", async () => {
  const first = (await call("set_up_game", { name: "Lava Ladle", idempotency_key: "github.com/me/lava-ladle" })).structuredContent;
  assert.equal(first.created, true);
  assert.match(first.key, /^pk_[0-9a-f]{36}$/);
  assert.match(first.snippet, new RegExp(first.key));
  assert.match(first.snippet, /http:\/\/in\.test/);
  const again = (await call("set_up_game", { name: "Renamed", idempotency_key: "github.com/me/lava-ladle" })).structuredContent;
  assert.equal(again.created, false);
  assert.equal(again.game.id, first.game.id);
  assert.equal(again.key, first.key);
  assert.equal((await post(batch({ key: first.key }))).status, 204);
  assert.equal(await count(first.game.id), 1);
  assert.match((await call("set_up_game", { name: "X", idempotency_key: "short" })).content[0].text, /8-100 characters/);
});
