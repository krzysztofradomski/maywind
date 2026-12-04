// Saved definitions (src/saved.ts): segments stored per game, checked on the way in, never found from another game.

import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteSaved, getSaved, listSaved, putSaved, SavedError } from "../../src/saved.ts";
import { SegmentError } from "../../src/segments.ts";
import { env, useWorker } from "../worker.ts";

useWorker();

const WINDOWS = { match: "all", rules: [{ kind: "attr", attr: "platform", op: "is", values: ["windows"] }] };

test("a segment is stored as its checked copy, listed by name, and found only in its own game", async () => {
	const saved = await putSaved(env.DB, "segment", "A", "win", "  Windows players ", {
		...WINDOWS,
		rules: [{ ...WINDOWS.rules[0], extra: "dropped" }],
		note: "dropped too",
	});
	assert.deepEqual([saved.id, saved.name, saved.def], ["win", "Windows players", WINDOWS]);
	await putSaved(env.DB, "segment", "A", "all", "All of them", {
		match: "any",
		rules: [{ kind: "spent", op: ">=", amount: 0 }],
	});
	assert.deepEqual(
		(await listSaved(env.DB, "segment", "A")).map((s) => s.name),
		["All of them", "Windows players"],
	);
	assert.deepEqual((await getSaved(env.DB, "segment", "A", "win"))?.def, WINDOWS);

	assert.equal(await getSaved(env.DB, "segment", "B", "win"), null);
	assert.deepEqual(await listSaved(env.DB, "segment", "B"), []);
	await deleteSaved(env.DB, "segment", "B", "win");
	assert.ok(await getSaved(env.DB, "segment", "A", "win"), "deleting in B leaves A's");

	// B saving the same id makes B's own segment; A's stays as it was.
	const other = { match: "all", rules: [{ kind: "first_seen", within_days: 3 }] };
	await putSaved(env.DB, "segment", "B", "win", "B's own", other);
	assert.deepEqual((await getSaved(env.DB, "segment", "A", "win"))?.name, "Windows players");
	assert.deepEqual((await getSaved(env.DB, "segment", "A", "win"))?.def, WINDOWS);
	assert.deepEqual((await getSaved(env.DB, "segment", "B", "win"))?.def, other);
	await deleteSaved(env.DB, "segment", "B", "win");

	// Saving again replaces it.
	await putSaved(env.DB, "segment", "A", "win", "Windows", WINDOWS);
	assert.equal((await getSaved(env.DB, "segment", "A", "win"))?.name, "Windows");
	await deleteSaved(env.DB, "segment", "A", "win");
	assert.equal(await getSaved(env.DB, "segment", "A", "win"), null);
});

test("a bad id, name or definition is refused with how to fix it, and nothing is stored", async () => {
	await assert.rejects(putSaved(env.DB, "segment", "A", "no spaces", "N", WINDOWS), SavedError);
	await assert.rejects(putSaved(env.DB, "segment", "A", "x", "", WINDOWS), /Give the segment a name/);
	await assert.rejects(putSaved(env.DB, "segment", "A", "x", { name: "object" }, WINDOWS), SavedError);
	await assert.rejects(putSaved(env.DB, "segment", "A", "x", "N".repeat(81), WINDOWS), /up to 80/);
	await assert.rejects(putSaved(env.DB, "segment", "A", "x", "N", { match: "all", rules: [] }), SegmentError);
	assert.equal(await getSaved(env.DB, "segment", "A", "x"), null);
});
