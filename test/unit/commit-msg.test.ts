// Commit titles follow Conventional Commits 1.0.0 (scripts/commit-msg.ts), checked by .githooks/commit-msg.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { check } from "../../scripts/commit-msg.ts";

test("a conventional title passes, with or without a scope and a breaking-change mark", () => {
	for (const title of [
		"fix: the session cookie is always Secure",
		"feat(sdk): previous keys",
		"feat(api)!: drop latest_ts_sdk",
		"chore(deps): bump ws to 8.23",
		"test(celld): copy package.json into the e2e project",
		"docs: changelog for 12 December",
	])
		assert.equal(check(title), null, title);
});

test("anything else is refused with the format to use", () => {
	for (const title of [
		"The session cookie is __Host-",
		"fix:no space",
		"fix: ",
		"Fix: capitalised type",
		"feature: not a type",
		"fix(): empty scope",
		"",
	])
		assert.match(check(title) ?? "", /type\(scope\)!?: description/, JSON.stringify(title));
});

test("git's own titles pass as written: merges, reverts and autosquash fixups", () => {
	for (const title of ['Merge branch "x"', 'Revert "fix: y"', "fixup! fix: y", "squash! feat: z", "amend! fix: y"])
		assert.equal(check(title), null, title);
});

test("the commit-msg hook runs the check on the message file, skipping git's comment lines", () => {
	const hook = ".githooks/commit-msg";
	assert.ok(statSync(hook).mode & 0o100, "the hook is executable");
	assert.match(readFileSync(hook, "utf8"), /node scripts\/commit-msg\.ts "\$1"/);
	const dir = mkdtempSync(join(tmpdir(), "maywind-commit-msg-"));
	const run = (message: string) => {
		writeFileSync(join(dir, "MSG"), message);
		return spawnSync(process.execPath, ["scripts/commit-msg.ts", join(dir, "MSG")], { encoding: "utf8" });
	};
	assert.equal(run("# Please enter the commit message\nfix: a title\n\nA body.\n").status, 0);
	const refused = run("A plain sentence\n");
	assert.equal(refused.status, 1);
	assert.match(refused.stderr, /conventionalcommits\.org/);
});
