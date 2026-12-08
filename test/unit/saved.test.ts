// Saved definitions (src/saved.ts): segments stored per game, checked on the way in, never found from another game.

import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteSaved, getSaved, listSaved, putSaved, SavedError } from "../../src/saved.ts";
import { FunnelError, SegmentError } from "../../src/segments.ts";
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

test("a funnel is stored per game as its checked copy, apart from segments", async () => {
	const def = {
		steps: [{ type: "design", name: "shop:open", extra: "dropped" }, { type: "business" }],
		window_hours: 24,
	};
	const saved = await putSaved(env.DB, "funnel", "A", "shop", "Shop", def);
	assert.deepEqual(saved.def, {
		steps: [{ type: "design", name: "shop:open" }, { type: "business" }],
		window_hours: 24,
	});
	assert.deepEqual(
		(await listSaved(env.DB, "funnel", "A")).map((f) => [f.id, f.name]),
		[["shop", "Shop"]],
	);
	assert.ok(!(await listSaved(env.DB, "segment", "A")).some((s) => s.id === "shop"), "segments are kept apart");
	assert.equal(await getSaved(env.DB, "funnel", "B", "shop"), null);
	await assert.rejects(putSaved(env.DB, "funnel", "A", "x", "N", { steps: [], window_hours: 24 }), FunnelError);
	await assert.rejects(putSaved(env.DB, "funnel", "A", "x", "", def), /Give the funnel a name/);
	assert.equal(await getSaved(env.DB, "funnel", "A", "x"), null);
	await deleteSaved(env.DB, "funnel", "A", "shop");
	assert.deepEqual(await listSaved(env.DB, "funnel", "A"), []);
});

test("deleting a segment removes its daily membership in that game only", async () => {
	await putSaved(env.DB, "segment", "A", "gone", "Going", WINDOWS);
	const add = (game: string, segment: string) =>
		env.DB.prepare("INSERT INTO segment_members (project_id, segment, install_id) VALUES (?, ?, 'install-0001')")
			.bind(game, segment)
			.run();
	await add("A", "gone");
	await add("A", "kept");
	await add("B", "gone");
	const left = async () =>
		(
			await env.DB.prepare("SELECT project_id || ':' || segment AS m FROM segment_members ORDER BY m").all<{
				m: string;
			}>()
		).results.map((r) => r.m);
	await deleteSaved(env.DB, "funnel", "A", "gone");
	assert.deepEqual(await left(), ["A:gone", "A:kept", "B:gone"], "a funnel of the same id isn't the segment");
	await deleteSaved(env.DB, "segment", "A", "gone");
	assert.deepEqual(await left(), ["A:kept", "B:gone"]);
});
