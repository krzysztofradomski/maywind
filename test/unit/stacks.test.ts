// Reading a minified stack through the build's source maps (admin/src/sourcemap.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { transformSync } from "esbuild";
import { filesIn, readableStack, type SourceMap, slimMap } from "../../admin/src/sourcemap.ts";

// A real minifier's output: one line of code, whose map says where each part came from.
const SOURCE = `type Boss = { hp: number };
const greet = (who: string) => "hi " + who;

export function strike(boss: Boss | null, damage: number) {
	greet("boss");
	if (damage > 100) {
		throw new Error("too strong");
	}
	return boss!.hp - damage;
}
`;
const built = transformSync(SOURCE, {
	loader: "ts",
	minify: true,
	format: "esm",
	sourcemap: true,
	sourcefile: "../../src/game/boss.ts",
});
const map = JSON.parse(built.map) as SourceMap;
/** Where a piece of the built code is, as a stack says it: line and column from 1. */
const at = (piece: string) => {
	const i = built.code.indexOf(piece);
	assert.ok(i >= 0, piece);
	const before = built.code.slice(0, i).split("\n");
	return `${before.length}:${before[before.length - 1].length + 1}`;
};

test("each place in a Chrome or Firefox stack becomes the file, line and column it was written at", () => {
	const line = SOURCE.split("\n").findIndex((l) => l.includes("throw new Error")) + 1;
	const column = SOURCE.split("\n")[line - 1].indexOf("new Error") + 1;
	const place = at("new Error");
	const maps = new Map([["index-Ks-ZzjNn.js", map]]);
	const host = "https://game.test/assets";
	assert.equal(
		readableStack(
			`Error: too strong\n    at s (${host}/index-Ks-ZzjNn.js:${place})\n    at ${host}/vendor-AAAAAAA1.js:1:20`,
			maps,
		),
		`Error: too strong\n    at s (src/game/boss.ts:${line}:${column})\n    at ${host}/vendor-AAAAAAA1.js:1:20`,
		"a file without a map stays as it came",
	);
	assert.equal(
		readableStack(`s@${host}/index-Ks-ZzjNn.js:${place}\n@debugger eval code:1:1`, maps),
		`s@src/game/boss.ts:${line}:${column}\n@debugger eval code:1:1`,
	);
});

test("the files a stack names are listed once each, scripts only", () => {
	assert.deepEqual(
		filesIn(
			"at a (https://x.test/assets/index-1.js:1:2)\nat b (https://x.test/assets/index-1.js:1:9)\nat c (game.mjs:3:4)\nat d (main.wasm:1:2)\nat boss.ts:4:5",
		),
		["index-1.js", "game.mjs"],
	);
	assert.deepEqual(filesIn(null), []);
});

test("a place outside the map, or a map that makes no sense, leaves the stack as it came", () => {
	const stack = "at s (index.js:1:5)";
	const through = (m: unknown) => readableStack(stack, new Map([["index.js", m as SourceMap]]));
	assert.equal(through({ sources: ["a.ts"], mappings: ";;AAAA" }), stack, "mapped further down only");
	assert.equal(through({ sources: [], mappings: "AAAA" }), stack, "a source that isn't listed");
	assert.equal(through({ sources: [null], mappings: "AAAA" }), stack);
	assert.equal(through({ sources: ["a.ts"], mappings: "!!!!" }), stack, "not base64");
	assert.equal(through({ sources: ["a.ts"], mappings: "A" }), stack, "generated code that came from nowhere");
	assert.equal(through({ sources: ["a.ts"], mappings: "AAAA" }), "at s (a.ts:1:1)");
});

test("a map loses the source code and what else isn't needed before it is sent", () => {
	assert.ok(built.map.includes("sourcesContent"));
	assert.deepEqual(slimMap(built.map), { version: 3, sources: map.sources, names: [], mappings: map.mappings });
	for (const bad of ["", "nope", "[]", "null", '{"sections":[]}', '{"sources":"a","mappings":"AAAA"}'])
		assert.equal(slimMap(bad), null, bad);
});
