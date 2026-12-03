// The public endpoints games talk to (src/ingest.ts): POST /v1/e and GET /v1/c.

import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.ts";
import { MAX_BODY_BYTES } from "../src/validate.ts";
import { api, batch, count, env, now, post, proxy, send, today, useWorker } from "./worker.mjs";

useWorker({ seed: false });

test("the event endpoint answers CORS preflight and rejects other routes and methods", async () => {
	const pre = await send("/v1/e", { method: "OPTIONS" });
	assert.equal(pre.status, 204);
	assert.equal(pre.headers.get("access-control-allow-origin"), "*");
	assert.equal((await send("/v1/e")).status, 405);
	assert.equal((await send("/v1/collect", { method: "POST" })).status, 404);
});

test("the event endpoint rejects invalid json and oversized bodies without writing", async () => {
	const before = await count("A");
	assert.equal((await post("{nope")).status, 400);
	assert.equal((await post(batch({}, { type: "nope" }))).status, 400);
	const huge = JSON.stringify(batch({ pad: "x".repeat(MAX_BODY_BYTES) }));
	assert.equal((await post(huge)).status, 413);
	// a streamed body with no content-length is capped too
	const stream = new ReadableStream({
		start(c) {
			c.enqueue(new TextEncoder().encode(huge));
			c.close();
		},
	});
	assert.equal((await send("/v1/e", { method: "POST", body: stream, duplex: "half" })).status, 413);
	assert.equal(await count("A"), before);
});

test("a known key writes rows, the install and its A/B assignment under its project", async () => {
	const before = await count("A");
	assert.equal((await post(batch({ ab: { speed_test: "fast" } }))).status, 204);
	assert.equal(await count("A"), before + 1);
	assert.equal(await count("B"), 0);
	const inst = await env.DB.prepare("SELECT * FROM install_log WHERE install_id = 'install-0001'").first();
	assert.deepEqual([inst.project_id, inst.first_day, inst.platform], ["A", today, "web"]);
	const asg = await env.DB.prepare(
		"SELECT project_id, variant FROM assignments WHERE experiment = 'speed_test'",
	).first();
	assert.deepEqual(asg, { project_id: "A", variant: "fast" });
	// the first variant reported wins
	await post(batch({ ab: { speed_test: "slow" } }));
	assert.equal(
		(await env.DB.prepare("SELECT variant FROM assignments WHERE experiment = 'speed_test'").first()).variant,
		"fast",
	);
});

test("an older offline event moves the install's first day back", async () => {
	await post(batch({ install: "install-late", session: "session-late" }, {}));
	await post(batch({ install: "install-late", session: "session-old1" }, { ts: now - 3 * 86400000 }));
	const row = await env.DB.prepare("SELECT first_day FROM install_log WHERE install_id = 'install-late'").first();
	assert.equal(row.first_day, new Date(now - 3 * 86400000).toISOString().slice(0, 10));
});

test("an unknown key is rejected and writes nothing", async () => {
	const total = (await env.DB.prepare("SELECT COUNT(*) AS n FROM events").first()).n;
	assert.equal((await post(batch({ key: "pk_missing" }))).status, 403);
	assert.equal((await send("/v1/c?k=pk_missing")).status, 403);
	assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM events").first()).n, total);
});

test("the project comes from the key, not the payload", async () => {
	assert.equal(
		(
			await post(
				batch(
					{ key: "pk_b", project_id: "A", install: "install-000b" },
					{ type: "error", status: undefined, name: "only-in-B" },
				),
			)
		).status,
		204,
	);
	const row = await env.DB.prepare("SELECT project_id FROM events WHERE name = 'only-in-B'").first();
	assert.equal(row.project_id, "B");
});

test("a rate-limited key gets 429 and writes nothing; country is kept only when it is a real code", async () => {
	const { id, key } = (await api("/games", { method: "POST", body: { name: "Edges" } })).body;
	const limited = { ...env, LIMITER: { limit: async () => ({ success: false }) } };
	const req = (b, cf) =>
		Object.assign(new Request("http://x/v1/e", { method: "POST", body: JSON.stringify(b) }), cf ? { cf } : {});
	assert.equal((await worker.fetch(req(batch({ key })), limited, proxy.ctx)).status, 429);
	assert.equal(await count(id), 0);
	for (const [install, country] of [
		["install-de01", "DE"],
		["install-tor1", "T1"],
		["install-xx01", "XX"],
		["install-low1", "de"],
		["install-none", undefined],
	]) {
		assert.equal((await worker.fetch(req(batch({ key, install }), { country }), env, proxy.ctx)).status, 204);
	}
	const { results } = await env.DB.prepare(
		"SELECT install_id, country FROM install_log WHERE project_id = ? ORDER BY install_id",
	)
		.bind(id)
		.all();
	assert.deepEqual(
		results.map((r) => [r.install_id, r.country]),
		[
			["install-de01", "DE"],
			["install-low1", null],
			["install-none", null],
			["install-tor1", null],
			["install-xx01", null],
		],
	);
});
