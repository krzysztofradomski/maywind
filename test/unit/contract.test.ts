// sdk/contract.json: the TypeScript SDK's contract, written by scripts/contract.ts, which every other SDK
// (Rust, Swift, Godot, C++) loads in its own tests. These tests keep the file true to sdk/wire.ts and the SDK.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { API, contract, PORT_API_TESTS } from "../../scripts/contract.ts";
import {
	cleanDetail,
	cleanMessage,
	leadingRun,
	MAX_DETAIL,
	MAX_MESSAGE,
	MESSAGE_TOO_LONG,
	PLATFORMS,
	problem,
	RUNTIMES,
	SDK_ID,
	variantFor,
} from "../../sdk/wire.ts";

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
	const exported = Object.keys(sdk)
		.filter((name) => name !== "SDK_VERSION") // a constant, not a call
		.sort();
	const rows = API.map((r) => r.ts).filter((n) => n !== "-" && !n.includes("."));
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

test("the error contract includes detail cleaning, validation and automatic capture APIs", () => {
	const c = contract();
	assert.equal(Reflect.get(c, "maxDetail"), 4000);
	assert.ok(c.problem.some((x) => x.expect === "detail is only for errors"));
	assert.ok(c.problem.some((x) => x.expect === "bad detail"));
	const cases = Reflect.get(c, "cleanDetail") as { input: string; expect: string }[];
	assert.ok(cases.length > 0);
	for (const x of cases) assert.equal(cleanDetail(x.input), x.expect);
	assert.equal(cases[0].expect, "Error\n\tat spawn (game.js:1:2) \nnext\nlast\nend");
	const row = c.api.find((r) => r.ts === "init.errors");
	assert.equal(row?.rust, "capture_panics");
	assert.equal(row?.cpp, "capture_panics");
	assert.equal(row?.swift, "captureExceptions");
	assert.equal(row?.godot, "-");
	assert.match(row?.why ?? "", /GDScript has no hook for script errors/);
	assert.match(c.api.find((r) => r.ts === "error")?.note ?? "", /detail/);
});

test("the shared detail contract covers URL and home-directory privacy", () => {
	const cases = [
		["https://game.test/a?token=secret#frag)", "https://game.test/a)"],
		["custom://host/a#frag next", "custom://host/a next"],
		["file:///C:/Users/alice/Users/bob/x.ts", "file://~~/x.ts"],
		["https://x/a?q=secret\u0085after", "https://x/a after"],
		["https://x/a?q=secret\ufeffafter", "https://x/a\ufeffafter"],
		["C:\\Users\\alice\\game.ts", "~\\game.ts"],
		["D:/Users/bob/game.ts", "~\\game.ts"],
		["/Users/alice/game.ts", "~/game.ts"],
		["/home/bob/game.ts", "~/game.ts"],
		["file:///C:/Users/alice/game.ts?key=secret#frag", "file://~/game.ts"],
		["file:///Users/bob/game.ts#frag", "file://~/game.ts"],
	];
	for (const [input, expect] of cases) {
		assert.equal(cleanDetail(input), expect);
		assert.ok(
			contract().cleanDetail.some((c) => c.input === input && c.expect === expect),
			input,
		);
	}
});

test("error cleaning bounds work before redaction", () => {
	const hostile = "a".repeat(4_000_000);
	for (const clean of [cleanMessage, cleanDetail]) {
		const start = performance.now();
		clean(hostile);
		assert.ok(performance.now() - start < 50);
	}
	assert.equal(cleanMessage(" ".repeat(2 * MAX_MESSAGE) + "late"), MESSAGE_TOO_LONG);
	assert.equal(cleanDetail("\r".repeat(2 * MAX_DETAIL) + "late"), "\n".repeat(MAX_DETAIL));
});

test("URLs end at JS whitespace after controls are cleaned", () => {
	for (const clean of [cleanMessage, cleanDetail]) {
		assert.equal(clean("https://x/a?q=secret\u0085after"), "https://x/a after");
		assert.equal(clean("https://x/a?q=secret\ufeffafter"), "https://x/a\ufeffafter");
	}
});

test("a bounded error text drops its trailing partial private token", () => {
	for (const [clean, limit] of [
		[cleanMessage, MAX_MESSAGE],
		[cleanDetail, MAX_DETAIL],
	] as const) {
		const prefix = "/Users/bob/ ".repeat(Math.floor((2 * limit - 12) / 12)).padEnd(2 * limit - 12, " ");
		const input = prefix + "/Users/alice/game.ts more";
		assert.equal(clean(input), clean(prefix));
		assert.ok(!clean(input).includes("alice"));
		assert.equal(clean("x".repeat(2 * limit + 1)), limit === MAX_MESSAGE ? MESSAGE_TOO_LONG : "");
		assert.equal(clean("x".repeat(2 * limit)), "x".repeat(limit));
		const cases = contract()[limit === MAX_DETAIL ? "cleanDetail" : "cleanMessage"];
		assert.ok(cases.some((c) => c.input === input && c.expect === clean(prefix)));
	}
});

test("the contract's SDK id cases are SDK_ID's own answers", () => {
	const { sdkId } = contract();
	assert.equal(sdkId.pattern, SDK_ID.source);
	assert.ok(sdkId.cases.some((x) => x.expect) && sdkId.cases.some((x) => !x.expect));
	for (const x of sdkId.cases) assert.equal(SDK_ID.test(x.input), x.expect, x.input);
});
