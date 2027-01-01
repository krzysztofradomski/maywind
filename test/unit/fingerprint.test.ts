import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { cleanDetail, MAX_DETAIL } from "../../sdk/wire.ts";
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
	assert.equal(fp, createHash("sha256").update("x\nspawn@game.js").digest("hex").slice(0, 16));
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

test("frame identity handles JS, Rust and Apple stacks and skips only SDK/runtime frames", async () => {
	const expected = await fingerprint("boom", "at spawn (game.js:1:2)");
	for (const detail of [
		"spawn@https://maywind.example/game.js:99:2",
		"spawn@file:///Users/alice/game.js:99:2",
		"at https://maywind.example/game.js:99:2",
		"0: std::backtrace::capture\n at /rust/std.rs:1:2\n1: core::panicking::panic\n at /rust/core.rs:3:4\n2: spawn\n at /home/alice/game.js:9:2",
		"0 CoreFoundation 0x1234 exception + 1\n1 libobjc 0x1234 exception + 2\n2 Foundation 0x1234 exception + 3\n3 libsystem_kernel 0x1234 exception + 4\n4 libdyld 0x1234 exception + 5\n5 Maywind 0x1234 report + 6\n6 game.js 0x1234 spawn + 42",
		"at report (maywind.ts:1:2)\nat Maywind.error (other.js:1:2)\nat maywind::error (other.js:1:2)\nat spawn (game.js:9:2)",
	]) {
		const actual = await fingerprint("boom", detail);
		if (detail === "at https://maywind.example/game.js:99:2")
			assert.equal(actual, await fingerprint("boom", "at game.js:1:2"));
		else if (detail.startsWith("0: std::")) assert.equal(actual, await fingerprint("boom", "0: spawn"));
		else assert.equal(actual, expected, detail);
	}
	assert.notEqual(expected, await fingerprint("boom", "0 game.js 0x1234 boss + 42"));
});

test("bundle hashes, queries, directories and locations do not split the same bug", async () => {
	assert.equal(
		await fingerprint("boom", "at spawn (file:///Users/alice/index-3f9a1c2b.js?secret=1#x:1:2)"),
		await fingerprint("boom", "spawn@file:///home/bob/index-987defab.js?secret=2#y:99:4"),
	);
	assert.equal(
		await fingerprint("boom", "at spawn (chunk12.js:1:2)"),
		await fingerprint("boom", "at spawn (chunk98.js:3:4)"),
	);
	assert.notEqual(
		await fingerprint("boom", "at spawn (game.js:1:2)"),
		await fingerprint("boom", "at boss (game.js:1:2)"),
	);
});

// Names a real `vite build` (8.4) gave its chunks: 8 characters of base64url, which may hold - and _ themselves.
test("the hash Vite puts in a file's name does not split the same bug", async () => {
	const first = await fingerprint("boom", "at spawn (https://game.test/assets/index-Ks-ZzjNn.js:1:1728)");
	for (const file of ["index-2IGiTCxm.js", "index-BupqCpua.js", "index-D_57r9WC.js", "index-B_-0vEMR.js"])
		assert.equal(await fingerprint("boom", `at spawn (https://game.test/assets/${file}:4:2)`), first, file);
	// One build's hash is hex by chance, or from another bundler: still the same file.
	assert.equal(await fingerprint("boom", "at spawn (index-3f9a1c2b.js:1:2)"), first);
	// The name before the hash still tells files apart, and a plain word of eight letters is no hash.
	assert.notEqual(await fingerprint("boom", "at spawn (three-2IGiTCxm.js:1:2)"), first);
	assert.notEqual(
		await fingerprint("boom", "at spawn (level-mountain.js:1:2)"),
		await fingerprint("boom", "at spawn (level-villages.js:1:2)"),
	);
});

test("fingerprint scans only 50 lines and 300 characters per line within its CPU budget", async () => {
	const empty = await fingerprint("boom", null);
	assert.equal(await fingerprint("boom", `${"ignored\n".repeat(50)}at spawn (game.js:1:2)`), empty);
	assert.equal(await fingerprint("boom", `${" ".repeat(300)}at spawn (game.js:1:2)`), empty);
	// Lines that start like an Apple frame and never get to its "+ 42".
	const unended = Array(14)
		.fill(`0 a 0x1${" ".repeat(292)}x`)
		.join("\n")
		.slice(0, MAX_DETAIL);
	for (const detail of ["@".repeat(MAX_DETAIL), `${"@:1".repeat(1333)}x`, unended]) {
		// The best of three rounds of 20: the work itself, without the pauses of a machine busy with the rest of the suite.
		let best = Number.POSITIVE_INFINITY;
		for (let round = 0; round < 3; round++) {
			const start = performance.now();
			for (let i = 0; i < 20; i++) await fingerprint("boom", detail);
			best = Math.min(best, (performance.now() - start) / 20);
		}
		assert.ok(best < 5, `average fingerprint time must be below 5 ms, was ${best.toFixed(2)} ms`);
	}
});

test("redacted URL frames still retain their symbol and file identity", async () => {
	const expected = await fingerprint("boom", "at spawn (index-abc123de.js:1:2)");
	for (const raw of [
		"at spawn (file:///Users/alice/index-3f9a1c2b.js?secret=1#x:1:2)",
		"spawn@file:///home/bob/index-987defab.js?secret=2#y:99:4",
	])
		assert.equal(await fingerprint("boom", cleanDetail(raw)), expected);
	const apple = "0 libobjc.A.dylib 0x1234 error + 2\n1 libdyld.dylib 0x1234 start + 3\n2 game 0x1234 spawn + 1";
	assert.equal(await fingerprint("boom", apple), await fingerprint("boom", "0 game 0x5678 spawn + 22"));
});

test("real Rust debug and release backtraces group by the game symbol", async () => {
	const fixture: { stacks: Record<string, Record<string, string>> } = JSON.parse(
		readFileSync(new URL("../fixtures/rust-backtraces.json", import.meta.url), "utf8"),
	);
	const groups = new Set<string>();
	for (const name of ["unwrap_alpha", "unwrap_beta", "index_alpha", "index_beta"]) {
		const debug = await fingerprint("panic", fixture.stacks.debug[name]);
		assert.equal(debug, await fingerprint("panic", fixture.stacks.release[name]), name);
		groups.add(debug);
	}
	assert.equal(groups.size, 4);
});

test("Rust qualified symbols skip SDK and runtime and erase generics and hashes", async () => {
	const game = "game::boss::<u32>::h0123456789abcdef";
	const prefix =
		"0: <maywind::Core>::report_panic\n1: <core::option::Option<u32>>::unwrap\n2: <usize as core::slice::index::SliceIndex<[u32]>>::index\n3: <alloc::vec::Vec<u32> as core::ops::index::Index<usize>>::index\n";
	assert.equal(
		await fingerprint("panic", `${prefix}4: ${game}`),
		await fingerprint("panic", "0: game::boss::<u64>\n at game.rs:1:2"),
	);
	assert.notEqual(await fingerprint("panic", `${prefix}4: ${game}`), await fingerprint("panic", null));
});

test("Rust trait implementations keep the type as their identity", async () => {
	const orc = await fingerprint("panic", "0: <game::Orc as game::Ai>::think");
	assert.equal(orc, await fingerprint("panic", "0: game::Orc::think"));
	assert.notEqual(orc, await fingerprint("panic", "0: <game::Elf as game::Ai>::think"));
});

test("Rust identifiers keep meaningful hex letters and numbers", async () => {
	for (const [a, b] of [
		["game::facade", "game::deface"],
		["level1::boss", "level2::boss"],
	])
		assert.notEqual(await fingerprint("panic", `0: ${a}`), await fingerprint("panic", `0: ${b}`));
	assert.equal(
		await fingerprint("panic", "0: game::run::{closure#1}"),
		await fingerprint("panic", "0: game::run::{closure#2}"),
	);
});

test("unknown symbols have no frame identity", async () => {
	for (const symbol of ["<unknown>", "unknown"]) {
		for (const prefix of [`0: ${symbol}\n`, `at ${symbol} (other.js:1:2)\n`, `0 other 0x1234 ${symbol} + 1\n`])
			assert.equal(await fingerprint("panic", `${prefix}1: game::boss`), await fingerprint("panic", "0: game::boss"));
		assert.equal(await fingerprint("panic", `0: ${symbol}`), await fingerprint("panic", null));
	}
});
