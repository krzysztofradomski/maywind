// scripts/celld-dev.ts: the entry `celld dev` runs locally, maywind's Worker plus a way in for migrations/.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { getPlatformProxy } from "wrangler";
import worker, { statements } from "../../scripts/celld-dev.ts";
import { authenticate, userSession } from "../../src/auth.ts";

let proxy: Awaited<ReturnType<typeof getPlatformProxy<Env>>>;
let env: Env;
before(async () => {
	// No remote bindings: the AI binding would need a Cloudflare login, which CI has none of.
	proxy = await getPlatformProxy<Env>({ configPath: "wrangler.jsonc", persist: false, remoteBindings: false });
	env = { ...proxy.env, ADMIN_TOKEN: "s3cret" };
});
after(() => proxy?.dispose());

const migrations = readdirSync("migrations")
	.sort()
	.map((name) => ({ name, sql: readFileSync(`migrations/${name}`, "utf8") }));
const migrate = (token: string | null, method = "POST") =>
	worker.fetch(
		new Request("http://x/__migrate", {
			method,
			body: method === "POST" ? JSON.stringify(migrations) : undefined,
			headers: token ? { authorization: `Bearer ${token}` } : {},
		}) as Request<unknown, IncomingRequestCfProperties>,
		env,
	);

test("a migration file splits into its statements, comments dropped", () => {
	assert.deepEqual(statements("-- a table\nCREATE TABLE a (x);\n\nCREATE INDEX i ON a (x); -- fast\n"), [
		"CREATE TABLE a (x)",
		"CREATE INDEX i ON a (x)",
	]);
});

test("migrations need the admin token and a POST", async () => {
	assert.equal((await migrate(null)).status, 404);
	assert.equal((await migrate("wrong")).status, 404);
	assert.equal((await migrate("s3cret", "GET")).status, 404);
});

test("each migration is applied once and recorded where wrangler and celld record them", async () => {
	const first = await migrate("s3cret");
	assert.equal(first.status, 200);
	assert.deepEqual(await first.json(), { applied: migrations.map((m) => m.name) });
	assert.deepEqual(await (await migrate("s3cret")).json(), { applied: [] });
	const { results } = await env.DB.prepare("SELECT name FROM d1_migrations ORDER BY id").all<{ name: string }>();
	assert.deepEqual(
		results.map((r) => r.name),
		migrations.map((m) => m.name),
	);
	assert.ok(await env.DB.prepare("SELECT COUNT(*) AS n FROM projects").first(), "the schema is there");
});

test("user sessions and API tokens cannot apply migration SQL", async () => {
	// The preceding migration test installs the schema; these credentials are otherwise valid.
	await env.DB.prepare(
		"INSERT INTO users (id, email, name, role, created_at) VALUES ('migration-viewer', 'migration@example.test', 'Viewer', 'viewer', 0)",
	).run();
	const token = "mw_migration_secret";
	const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("hex");
	await env.DB.prepare(
		"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES ('migration', ?, 'Agent', 'owner', '*', 1, 0)",
	)
		.bind(hash)
		.run();
	const credentials: Record<string, string>[] = [
		{ cookie: `__Host-mw_session=${await userSession(env, "migration-viewer", 0)}` },
		{ authorization: `Bearer ${token}` },
	];
	for (const headers of credentials) {
		const req = new Request("http://x/__migrate", {
			method: "POST",
			headers,
			body: JSON.stringify([{ name: "forbidden.sql", sql: "CREATE TABLE forbidden (x)" }]),
		});
		assert.equal((await authenticate(req, env))?.kind, headers.cookie ? "user" : "api_token");
		// The local entry receives the runtime Request type in production; this plain Request stands in for it.
		const response = await worker.fetch(req as Request<unknown, IncomingRequestCfProperties>, env);
		assert.equal(response.status, (await migrate(null)).status);
		assert.equal(response.status, 404);
		assert.equal(await response.text(), "");
	}
	assert.equal(await env.DB.prepare("SELECT name FROM sqlite_master WHERE name = 'forbidden'").first(), null);
});

test("everything else is maywind's Worker", async () => {
	const res = await worker.fetch(new Request("http://x/api/me") as Request<unknown, IncomingRequestCfProperties>, env);
	assert.equal(res.status, 401);
});
