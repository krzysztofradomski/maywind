// src/bytes.ts: bytes as hex and as base64url, against known values.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fromBase64Url, hex, toBase64Url } from "../../src/bytes.ts";

test("bytes become lower-case hex, two digits each", () => {
	assert.equal(hex(new Uint8Array([0, 10, 171, 255])), "000aabff");
	assert.equal(hex(new Uint8Array([1, 2, 3]).buffer), "010203");
	assert.equal(hex(new Uint8Array()), "");
});

test("base64url has no padding, uses - and _, and reads back whatever its length", () => {
	assert.equal(toBase64Url(new Uint8Array([251, 255, 191])), "-_-_");
	assert.equal(toBase64Url(new Uint8Array([1])), "AQ");
	for (let n = 0; n < 70; n++) {
		const bytes = crypto.getRandomValues(new Uint8Array(n));
		assert.equal(toBase64Url(bytes), Buffer.from(bytes).toString("base64url"));
		assert.deepEqual(fromBase64Url(toBase64Url(bytes)), bytes);
	}
	assert.throws(() => fromBase64Url("not base64!"));
});
