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
	MAX_BATCH_BYTES,
	MAX_DETAIL,
	MAX_MESSAGE,
	MAX_QUEUE,
	MAX_QUEUE_BYTES,
	MESSAGE_TOO_LONG,
	PLATFORMS,
	problem,
	queueOverflow,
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
		const queue = x.queue.flatMap(([s, v, n, bytes]) => Array.from({ length: n }, () => ({ s, v, bytes })));
		const sizes: number[] = [];
		for (let q = queue; q.length; q = q.slice(sizes.at(-1))) sizes.push(leadingRun(q, x.overhead));
		assert.deepEqual(sizes, x.expect);
	}
	for (const x of c.queueOverflow)
		assert.equal(queueOverflow(x.queue.flatMap(([n, bytes]) => Array<number>(n).fill(bytes))), x.expect);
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
		// The path runs to whitespace, so a ) after a query goes with it.
		["https://game.test/a?token=secret#frag)", "https://game.test/a"],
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

// The fastest of three runs, in milliseconds: the work itself, without a busy machine's pauses.
const fastest = (run: () => void) =>
	Math.min(
		...[1, 2, 3].map(() => {
			const start = performance.now();
			run();
			return performance.now() - start;
		}),
	);

test("error cleaning bounds work before redaction", () => {
	const hostile = "a".repeat(4_000_000);
	for (const clean of [cleanMessage, cleanDetail]) assert.ok(fastest(() => clean(hostile)) < 50);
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

test("a batch stops at MAX_BATCH_BYTES of encoded JSON as well as at MAX_EVENTS, and always takes one event", () => {
	const c = contract();
	assert.equal(c.maxBatchBytes, 60_000);
	const run = (n: number, bytes: number) => Array.from({ length: n }, () => ({ s: "s1", v: "1", bytes }));
	// overhead + k events + (k - 1) commas: 1 + 10 * 5999 + 9 is exactly the budget, one byte more is over it.
	assert.equal(leadingRun(run(20, 5999), 1), 10);
	assert.equal(leadingRun(run(20, 5999), 2), 9);
	assert.equal(leadingRun(run(3, MAX_BATCH_BYTES + 1), 200), 1, "an event over the budget goes alone");
	assert.equal(leadingRun([...run(2, 100), ...run(1, 70_000)], 200), 2);
	assert.equal(leadingRun(run(150, 10), 200), 100);
	for (const expect of [
		[59, 41],
		[10, 10],
		[9, 9, 2],
		[1, 3],
		[2, 1],
	])
		assert.ok(
			c.batches.some((b) => JSON.stringify(b.expect) === JSON.stringify(expect)),
			`a contract case sent as ${expect.join(", ")}`,
		);
});

test("the saved queue keeps the newest events within MAX_QUEUE and MAX_QUEUE_BYTES", () => {
	const c = contract();
	assert.equal(c.maxQueueBytes, 1_000_000);
	assert.equal(queueOverflow(Array(MAX_QUEUE + 1).fill(10)), 1);
	// "[" + the events joined by commas + "]": 499,998 and 499,999 bytes make 1,000,000, one more byte is over.
	assert.equal(queueOverflow([499_998, 499_999]), 0);
	assert.equal(queueOverflow([499_999, 499_999]), 1);
	assert.equal(queueOverflow([400_000, 400_000, 400_000]), 1);
	assert.equal(queueOverflow([MAX_QUEUE_BYTES]), 1, "an event that can't fit is not kept");
	assert.equal(queueOverflow([]), 0);
	assert.ok(c.queueOverflow.length >= 5);
});

test("home folders with spaces, at the end of the text, and URL credentials are redacted", () => {
	const cases = [
		["C:\\Users\\John Smith\\AppData\\x", "~\\AppData\\x"],
		["open /Users/ana", "open ~"],
		["'/home/ana'", "'~'"],
		['"/Users/ana" (C:\\Users\\ana) /home/ana\tnext', '"~" (~) ~\tnext'],
		["https://user:pass@x.test/a", "https://x.test/a"],
		["https://user:p@ss@x.test/a?k=1 ftp://anon@host/b", "https://x.test/a ftp://host/b"],
		["https://x.test/a@b", "https://x.test/a@b"],
		// Credentials go before the query and fragment are cut: a `?`, `#` or `)` in them doesn't end the host.
		["https://user:pa#ss@x.test/a", "https://x.test/a"],
		["https://u:p?q@x.test/a?t=1", "https://x.test/a"],
		["https://u:p)q@x.test/a", "https://x.test/a"],
		["https://x.test/a?b=c@d", "https://x.test/a"],
		["f\u0130le:///C:/Users/ana/x", "f\u0130le:///~\\x"],
		["file:///C:/Users/John Smith/game.ts", "file://~/game.ts"],
		["/Users/ana and /Users/bob/x", "~~/x"],
		["C:\\Users\\ana and C:\\Users\\bob\\x", "~ and ~\\x"],
		[`/home/${"a".repeat(64)}/x /home/${"b".repeat(65)}/x`, `~/x /home/${"b".repeat(65)}/x`],
		["/Users/ana\nb/x", "~\nb/x"],
	];
	const contracted = [...contract().cleanDetail, ...contract().cleanMessage];
	for (const [input, expect] of cases) {
		assert.equal(cleanDetail(input), expect, input);
		assert.ok(
			contracted.some((c) => c.input === input),
			`contract case: ${input}`,
		);
	}
	assert.equal(cleanMessage("open /Users/ana"), "open ~");
	assert.equal(cleanMessage("\u200bboom\u200b"), "\u200bboom\u200b", "JS trim keeps U+200B");
	assert.equal(cleanDetail("a\r\n\u0301b\r\u{1F3FB}c"), "a\n\u0301b\n\u{1F3FB}c");
});

test("an @ in a query or fragment, or a ) in a path, never lets the query through", () => {
	const contracted = [...contract().cleanDetail, ...contract().cleanMessage];
	const inContract = (input: string) =>
		assert.ok(
			contracted.some((c) => c.input === input),
			`contract case: ${input}`,
		);
	// After the last @ only host characters stay, so an @ in a query can't pass the rest of it off as a host.
	for (const input of [
		"https://x.test?email=ana@mail.test&token=SECRET",
		"https://x.test#state=a@b&access_token=SECRET",
		"(see https://x.test?e=a@b&sig=SECRET)",
		"https://[::1]?e=a@b&t=SECRET",
		"https://x.test\\?e=a@b&t=SECRET",
		"ws://u:p@h?x@y&t=SECRET",
		// The path runs to whitespace: a ) in it doesn't end the URL before its query.
		"https://x.test/a(b)?t=SECRET",
		"https://x.test/a)?t=SECRET",
	]) {
		for (const clean of [cleanDetail, cleanMessage]) assert.doesNotMatch(clean(input), /SECRET/, input);
		inContract(input);
	}
	assert.equal(cleanDetail("https://x.test/a(b)?t=SECRET"), "https://x.test/a(b)");
	assert.equal(cleanDetail("https://x.test/a)?t=SECRET"), "https://x.test/a)");
	assert.equal(cleanDetail("https://user:pw@[::1]:8080/a?t=1"), "https://[::1]:8080/a");
	assert.doesNotMatch(cleanDetail("(see https://x.test/a?t=1)"), /t=1/);
	inContract("(see https://x.test/a?t=1)");
	// Only ASCII letters start a scheme: the Kelvin sign and the long s are not k and s.
	for (const input of ["\u212a://u:p@x.test/a?t=SECRET", "http\u017f://u:p@x.test/a"]) {
		assert.equal(cleanDetail(input), input);
		inContract(input);
	}
});

test("redaction stays linear on 4 million characters of adversarial input", () => {
	const hostile = [
		"/Users/".repeat(600_000),
		`C:\\Users\\${" ".repeat(63)}`.repeat(56_000),
		`/home/${"a".repeat(63)} `.repeat(60_000),
		"https://a:".repeat(400_000),
		"x://)".repeat(800_000),
		"x://a)@".repeat(600_000),
		"x://h?a@".repeat(500_000),
		`file:///C:/Users/${"x".repeat(70)}`.repeat(46_000),
		`/Users/${"x".repeat(63)}`.repeat(58_000),
	];
	for (const text of hostile) {
		assert.ok(text.length >= 4_000_000);
		for (const clean of [cleanMessage, cleanDetail])
			assert.ok(fastest(() => clean(text)) < 50, `${clean.name} on ${text.slice(0, 12)}`);
	}
});
