// The demo game generator (src/demo.ts): live players for the Live page.

import assert from "node:assert/strict";
import { test } from "node:test";
import { DEMO_ID, seedDemo, simulateLive } from "../../src/demo.ts";
import { fingerprint } from "../../src/fingerprint.ts";
import { env, useWorker } from "../worker.ts";

useWorker({ demo: true });

test("live players are timed from the moment they are given, not from a second look at the clock", async () => {
	// The build records the Live page's loop from one moment; if the clock moves on before the players are made
	// (a busy machine), their last events must still end where the 90-second loop does.
	const now = Date.now() + 3_600_000;
	const clock = Date.now;
	Date.now = () => now + 5;
	let made: number;
	try {
		made = await simulateLive(env, now);
	} finally {
		Date.now = clock;
	}
	const { results } = await env.DB.prepare("SELECT ts FROM events WHERE project_id = ? AND ts > ?")
		.bind(DEMO_ID, now)
		.all<{ ts: number }>();
	assert.equal(results.length, made);
	assert.ok(made > 100, `${made} events`);
	const last = Math.max(...results.map((r) => r.ts));
	assert.ok(last <= now + 90_000, `the last event is ${last - now} ms in, after the loop's 90000`);
});

test("the demo game errors carry a stack and a fingerprint from the start, and its purchases and events carry fields", async () => {
	await seedDemo(env, 0);
	const { results: errors } = await env.DB.prepare(
		"SELECT name, detail, fp FROM events WHERE project_id = ? AND type = 'error' GROUP BY 1, 2, 3",
	)
		.bind(DEMO_ID)
		.all<{ name: string; detail: string | null; fp: string | null }>();
	assert.ok(errors.length >= 2, "at least two kinds of error");
	for (const e of errors) {
		assert.ok(e.detail?.includes("\n    at "), `${e.name} has a stack`);
		assert.equal(e.fp, await fingerprint(e.name, e.detail), `${e.name} has the Worker fingerprint`);
	}
	const { results: fields } = await env.DB.prepare(
		"SELECT type, json_extract(fields, '$.hero') AS hero, json_extract(fields, '$.difficulty') AS difficulty FROM events WHERE project_id = ? AND fields IS NOT NULL AND type != 'error' GROUP BY 1, 2, 3",
	)
		.bind(DEMO_ID)
		.all<{ type: string; hero: string | null; difficulty: string | null }>();
	assert.ok(
		fields.some((f) => f.type === "business" && f.hero && f.difficulty),
		"purchases carry hero and difficulty",
	);
	assert.ok(
		fields.some((f) => f.type === "design" && f.hero),
		"custom events carry hero",
	);
});
