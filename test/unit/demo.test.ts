// The demo game generator (src/demo.ts): live players for the Live page.

import assert from "node:assert/strict";
import { test } from "node:test";
import { DEMO_ID, simulateLive } from "../../src/demo.ts";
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
