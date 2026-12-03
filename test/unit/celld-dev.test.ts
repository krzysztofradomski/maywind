// scripts/celld-dev.ts: the entry `celld dev` runs locally, maywind's Worker plus a way in for migrations/.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { getPlatformProxy } from "wrangler";
import worker, { statements } from "../../scripts/celld-dev.ts";

let proxy: Awaited<ReturnType<typeof getPlatformProxy<Env>>>;
let env: Env;
before(async () => {
	proxy = await getPlatformProxy<Env>({ configPath: "wrangler.jsonc", persist: false });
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

test("everything else is maywind's Worker", async () => {
	const res = await worker.fetch(new Request("http://x/api/me") as Request<unknown, IncomingRequestCfProperties>, env);
	assert.equal(res.status, 401);
});
