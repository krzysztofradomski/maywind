// sdk/contract.json: the TypeScript SDK's contract, written by scripts/contract.ts, which every other SDK
// (Rust, Swift, Godot, C++) loads in its own tests. These tests keep the file true to sdk/wire.ts and the SDK.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { API, contract, PORT_API_TESTS } from "../../scripts/contract.ts";
import { leadingRun, PLATFORMS, problem, RUNTIMES, variantFor } from "../../sdk/wire.ts";

test("sdk/contract.json is what scripts/contract.ts writes from sdk/wire.ts (run `pnpm run contract`)", () => {
	assert.deepEqual(JSON.parse(readFileSync("sdk/contract.json", "utf8")), contract());
});

test("the contract's cases are the TS SDK's own answers", () => {
	const c = contract();
	assert.deepEqual(c.platforms, [...PLATFORMS]);
	assert.deepEqual(c.runtimes, [...RUNTIMES]);
	assert.ok(c.problem.length >= 30, "a case for every branch of problem()");
	assert.ok(c.problem.some((x) => x.expect === null) && c.problem.some((x) => x.expect !== null));
	for (const x of c.problem) assert.equal(problem(x.event), x.expect);
	for (const x of c.assign) assert.equal(variantFor(x.install, x.experiment), x.expect);
	assert.ok(new Set(c.assign.map((x) => x.expect)).size >= 3, "the assign cases land in more than one variant");
	for (const x of c.batches) {
		const queue = x.queue.flatMap(([s, v, n]) => Array.from({ length: n }, () => ({ s, v })));
		const sizes: number[] = [];
		for (let q = queue; q.length; q = q.slice(sizes.at(-1))) sizes.push(leadingRun(q));
		assert.deepEqual(sizes, x.expect);
	}
});

test("every export of the TS SDK has a row in the API table, and every row names one", async () => {
	const sdk: Record<string, unknown> = await import("../../public/sdk/maywind.js");
	const exported = Object.keys(sdk).sort();
	const rows = API.map((r) => r.ts).filter((n) => n !== "-");
	assert.deepEqual([...rows].sort(), exported, "rows for exactly the SDK's exports");
	assert.equal(new Set(rows).size, rows.length, "one row each");
	for (const r of API.filter((r) => r.ts === "-"))
		assert.ok(r.why, `${r.rust || r.swift || r.godot || r.cpp}: a call the TS SDK lacks says why`);
});

test("each port's API test calls every function the table gives that port", () => {
	for (const [port, file] of Object.entries(PORT_API_TESTS)) {
		assert.ok(existsSync(file), `${port}: ${file} exists`);
		const text = readFileSync(file, "utf8");
		for (const row of API) {
			const name = row[port as keyof typeof PORT_API_TESTS];
			if (name !== "-") assert.match(text, new RegExp(`\\b${name}\\b`), `${file} calls ${name}`);
		}
	}
});

test("the contract records the field limit, validation cases and optional fields on every event call", () => {
	const c = contract();
	assert.equal(c.maxFields, 16);
	assert.equal(c.maxFieldText, 100);
	assert.equal(c.maxBodyBytes, 4_194_304);
	for (const why of ["too many fields", "bad field name", "bad field value"])
		assert.ok(
			c.problem.some((x) => x.expect === why),
			why,
		);
	for (const call of ["progress", "design", "purchase", "earn", "spend", "ad", "error"])
		assert.match(c.api.find((row) => row.ts === call)?.note ?? "", /optional fields/);
});
