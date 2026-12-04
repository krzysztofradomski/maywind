import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fingerprint } from "../../src/fingerprint.ts";

test("messages that differ only in numbers and ids share a fingerprint", async () => {
	for (const [a, b] of [
		["Enemy 42 not found", "Enemy 7 not found"],
		["id abcdef missing", "id 123abc missing"],
		["id 0xabcdef missing", "id 0x123456 missing"],
		["bad 'mage'", 'bad "knight"'],
		["bad `mage`", "bad 'knight'"],
		["fetch https://one.test/a42 failed", "fetch http://two.test/b7 failed"],
	])
		assert.equal(await fingerprint(a, null), await fingerprint(b, null));
	assert.notEqual(await fingerprint("Enemy not found", null), await fingerprint("Boss not found", null));
});

test("fingerprints use the first game frame and omit locations' line and column numbers", async () => {
	const fp = await fingerprint("x", "at spawn (game.js:10:3)");
	assert.match(fp, /^[0-9a-f]{16}$/);
	assert.equal(fp, createHash("sha256").update("x\nat spawn (game.js)").digest("hex").slice(0, 16));
	assert.equal(
		fp,
		await fingerprint("x", "Error: x\n at report (maywind.js:1:2)\n at spawn (game.js:99:1)\n at boss (other.js:1)"),
	);
	assert.equal(fp, await fingerprint("x", "at spawn (game.js:99)"));
	assert.notEqual(fp, await fingerprint("x", "at boss (game.js:10:3)"));
	assert.equal(await fingerprint("x", null), await fingerprint("x", "Error: x\nat report (MAYWIND.js:1:2)"));
	assert.equal(
		await fingerprint("x", "spawn@https://game.test/game.js:10:3"),
		await fingerprint("x", "spawn@https://game.test/game.js:99:1"),
	);
	assert.equal(await fingerprint("x", "Error: x"), await fingerprint("x", null));
});
