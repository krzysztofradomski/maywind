// Error statuses (src/errors.ts): reading a PATCH body, setting a status per game, and noticing a resolved group that
// came back in a new version. The grouping itself is metrics.ts's (see metrics.test.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { changeStatus, errorDetail, isStatus, listErrors, readChange, STATUSES } from "../../src/errors.ts";
import { HttpError } from "../../src/http.ts";
import { addDays, type Ctx } from "../../src/metrics.ts";
import { api, batch, type Created, env, post, today, useWorker } from "../worker.ts";

useWorker();

const month = { from: addDays(today, -29), to: today };
const ctx = (id: string): Ctx => ({ db: env.DB, id, f: month });
const game = async (name: string) => (await api<Created>("/games", { method: "POST", body: { name } })).body;
// One error from a version, with the same stack each time, so every crash of one game is one group.
const crash = (key: string, version: string, install = "install-1") =>
	post(
		batch(
			{ key, install, session: `session-${install}-${version.replaceAll(".", "-")}`, version },
			{
				type: "error",
				name: `Boss ${version} crashed`,
				status: undefined,
				detail: "at spawn (game.js:1:2)",
				ts: Date.now(),
			},
		),
	);
// Server time moves on between a resolve and the next event.
const later = () => new Promise((r) => setTimeout(r, 15));
const refusal = (f: () => unknown, status: number, why: RegExp) =>
	assert.throws(f, (e: unknown) => e instanceof HttpError && e.status === status && why.test(e.message));

test("isStatus takes the three statuses and nothing else", () => {
	assert.deepEqual(STATUSES, ["open", "resolved", "ignored"]);
	for (const s of STATUSES) assert.ok(isStatus(s));
	for (const odd of ["reopen", "Open", "", null, 1, "constructor"]) assert.equal(isStatus(odd), false, String(odd));
});

test("readChange reads a status, reopen as open, and again only with resolved", () => {
	assert.deepEqual(readChange({ status: "reopen" }), { status: "open", note: undefined, again: false });
	assert.deepEqual(readChange({ status: "resolved", again: true }), {
		status: "resolved",
		note: undefined,
		again: true,
	});
	refusal(() => readChange({}), 400, /status must be one of open, resolved, ignored, or reopen/);
	refusal(() => readChange({ status: "fixed" }), 400, /status must be one of/);
	refusal(() => readChange({ status: "resolved", again: "yes" }), 400, /again must be true or false/);
	refusal(() => readChange({ status: "ignored", again: true }), 400, /again goes with status resolved/);
});

test("readChange keeps a note as plain text: control characters out, trimmed, cut to 500 characters", () => {
	const note = (n: unknown) => readChange({ status: "open", note: n }).note;
	assert.equal(note(undefined), undefined, "left out keeps the note");
	assert.equal(note(null), null, "null clears it");
	assert.equal(note("   "), null, "blank clears it");
	assert.equal(note("  fixed\u0000 in\u007f 1.2\nsee #4 \u0007"), "fixed in 1.2\nsee #4");
	// Cut by characters, not UTF-16 units: an emoji is never split in half.
	const long = note(`${"a".repeat(499)}😀😀`);
	assert.equal(Array.from(long ?? "").length, 500);
	assert.ok(long?.endsWith("😀"));
	refusal(() => note(42), 400, /note must be text/);
	refusal(() => note("x".repeat(10001)), 400, /note is too long: 500 characters at most/);
});

test("a status belongs to one game: the same fingerprint in another game stays open", async () => {
	const a = await game("Errors A");
	const b = await game("Errors B");
	await crash(a.key, "1.0.0");
	await crash(b.key, "1.0.0");
	const [inA] = await listErrors(ctx(a.id));
	const [inB] = await listErrors(ctx(b.id));
	assert.equal(inA.id, inB.id, "one stack, one fingerprint");
	await changeStatus(ctx(a.id), inA.id, { status: "ignored", note: "a's call", again: false });
	assert.deepEqual(
		(await listErrors(ctx(a.id))).map((g) => [g.status, g.note]),
		[["ignored", "a's call"]],
	);
	assert.deepEqual(
		(await listErrors(ctx(b.id))).map((g) => [g.status, g.note]),
		[["open", null]],
	);
	assert.deepEqual((await listErrors(ctx(b.id), { status: "ignored" })).length, 0);
	assert.equal((await errorDetail(ctx(b.id), inA.id))?.status, "open");
});

test("a resolved group seen again in a new version is regressed; resolving again clears it", async () => {
	const g = await game("Errors regress");
	await crash(g.key, "1.0.0");
	const [group] = await listErrors(ctx(g.id));
	const resolved = await changeStatus(ctx(g.id), group.id, { status: "resolved", note: undefined, again: false });
	assert.deepEqual([resolved.status, resolved.regressed], ["resolved", false]);
	assert.ok(resolved.resolved_at);
	await later();
	await crash(g.key, "1.0.0", "install-2");
	assert.equal((await listErrors(ctx(g.id)))[0].regressed, false, "the same version again is not a regression");
	await crash(g.key, "1.1.0");
	assert.equal((await listErrors(ctx(g.id), { regressed: true }))[0]?.id, group.id);
	// A note change keeps the status, and so the regression.
	const noted = await changeStatus(ctx(g.id), group.id, { status: "resolved", note: "looking", again: false });
	assert.deepEqual([noted.regressed, noted.note], [true, "looking"]);
	const again = await changeStatus(ctx(g.id), group.id, { status: "resolved", note: undefined, again: true });
	assert.deepEqual([again.regressed, again.note], [false, "looking"]);
	assert.deepEqual(await listErrors(ctx(g.id), { regressed: true }), []);
	// Reopening forgets when it was resolved.
	const open = await changeStatus(ctx(g.id), group.id, { status: "open", note: null, again: false });
	assert.deepEqual([open.status, open.resolved_at, open.note], ["open", null, null]);
});

test("changing the status of a group with no events in 90 days answers 404, and a detail of one is null", async () => {
	const g = await game("Errors none");
	await assert.rejects(
		changeStatus(ctx(g.id), "0123456789abcdef", { status: "resolved", note: undefined, again: false }),
		(e: unknown) => e instanceof HttpError && e.status === 404 && /last 90 days/.test(e.message),
	);
	assert.equal(await errorDetail(ctx(g.id), "0123456789abcdef"), null);
	assert.deepEqual(await listErrors(ctx(g.id)), []);
});
