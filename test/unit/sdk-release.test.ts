// What a GitHub release of the SDKs carries (scripts/sdk-release.ts): the files beside the C/C++ archives, and the notes.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { releaseFiles } from "../../scripts/sdk-release.ts";
import { SDK_VERSIONS } from "../../src/metrics.ts";

const TAG = "sdk-v9.9.9";
const files = new Map(releaseFiles(TAG).map((f) => [f.name, f.data]));

test("a release carries the web SDK as built, the Godot addon as a zip, and its notes", () => {
	assert.deepEqual([...files.keys()].sort(), ["maywind-godot.zip", "maywind.d.ts", "maywind.js", "notes.md"]);
	assert.deepEqual(files.get("maywind.js"), readFileSync("public/sdk/maywind.js"));
	assert.deepEqual(files.get("maywind.d.ts"), readFileSync("public/sdk/maywind.d.ts"));
});

test("the Godot zip unpacks into a project as addons/maywind, with the plugin's files as they are", () => {
	const zipped = Buffer.from(files.get("maywind-godot.zip") ?? []).toString("latin1");
	for (const name of ["plugin.cfg", "plugin.gd", "maywind.gd", "README.md"]) {
		assert.ok(zipped.includes(`addons/maywind/${name}`), name);
		assert.ok(
			zipped.includes(readFileSync(`sdk/godot/addons/maywind/${name}`, "latin1")),
			`${name} is stored unchanged`,
		);
	}
	const entries = zipped.split("PK\x01\x02").length - 1;
	assert.equal(entries, readdirSync("sdk/godot/addons/maywind").length, "only the addon's own files");
});

test("the notes name each SDK's version and how to get that release of it", () => {
	const notes = Buffer.from(files.get("notes.md") ?? []).toString("utf8");
	for (const version of Object.values(SDK_VERSIONS)) assert.ok(notes.includes(`| ${version} |`), version);
	assert.ok(notes.includes(`tag = "${TAG}"`), "the Rust crate at this tag");
	assert.match(notes, /maywind-cpp-<platform>\.tar\.gz/);
	assert.match(notes, /no archive for your platform.*from source/, "a release may lack a platform's archive");
	assert.match(notes, /releases\/latest\/download\/maywind\.js/, "the address that stays the same across releases");
});
