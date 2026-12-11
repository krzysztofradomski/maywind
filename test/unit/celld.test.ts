// scripts/celld.ts: the config celld gets from wrangler.jsonc, and what a celld deploy runs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { experimental_readRawConfig } from "wrangler";
import { celldConfig } from "../../scripts/celld.ts";

// The top-level keys `celld deploy` accepts (docs/cloudflare-compat.md in denoland/celld, v0.6.3). Any other key
// stops its deploy.
const CELLD_KEYS = [
	"$schema",
	"name",
	"main",
	"no_bundle",
	"compatibility_date",
	"compatibility_flags",
	"durable_objects",
	"migrations",
	"assets",
	"services",
	"triggers",
	"vars",
	"d1_databases",
	"kv_namespaces",
	"queues",
	"workflows",
	"r2_buckets",
	"worker_loaders",
	"containers",
	"define",
	"rules",
];
const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });

test("celld gets wrangler.jsonc without the keys it refuses, and nothing else changes", () => {
	const out = celldConfig(rawConfig);
	for (const key of Object.keys(out)) assert.ok(CELLD_KEYS.includes(key), `celld deploy refuses "${key}"`);
	for (const key of ["ratelimits", "secrets", "env", "observability"]) assert.ok(!(key in out), key);
	assert.deepEqual(out.assets, rawConfig.assets);
	assert.deepEqual(out.d1_databases, rawConfig.d1_databases);
	assert.deepEqual(out.kv_namespaces, rawConfig.kv_namespaces);
	assert.deepEqual(out.vars, rawConfig.vars);
	assert.equal(out.main, "src/index.ts");
});

// celld 0.6.3 has no Workers AI (docs/cloudflare-compat.md: "Workers AI | No"), so the agent's binding stays behind.
// AI_BASE_URL and AI_MODEL are plain vars and go along: with AI_BASE_URL set the agent runs on that provider.
test("Workers AI stays behind on celld", () => {
	assert.deepEqual(rawConfig.ai, { binding: "AI" });
	assert.deepEqual(rawConfig.env?.hosted?.ai, { binding: "AI" }, "and the hosted deployment has it too");
	const out = celldConfig(rawConfig);
	assert.ok(!("ai" in out));
	assert.ok(rawConfig.vars?.AI_MODEL);
	assert.equal(rawConfig.vars?.AI_BASE_URL, "", "Workers AI unless a provider is named");
	assert.deepEqual(out.vars, rawConfig.vars);
});

// celld 0.6.3 takes triggers (a `celld deploy --dry-run` with the cron passes), so the 5-minute tick goes with it.
test("the job runner's cron trigger goes to celld as it is", () => {
	const cron = { crons: ["*/5 * * * *"] };
	assert.deepEqual(rawConfig.triggers, cron);
	assert.deepEqual(rawConfig.env?.hosted?.triggers, cron, "and the hosted deployment has it too");
	assert.deepEqual(celldConfig(rawConfig).triggers, cron);
});

test("the admin token goes into vars and the entry can be swapped, without touching the input", () => {
	const out = celldConfig(rawConfig, { main: "scripts/celld-dev.ts", vars: { ADMIN_TOKEN: "t0ken" } });
	assert.equal(out.main, "scripts/celld-dev.ts");
	assert.deepEqual(out.vars, { ...rawConfig.vars, ADMIN_TOKEN: "t0ken" });
	assert.equal(rawConfig.main, "src/index.ts");
	assert.ok(!(rawConfig.vars && "ADMIN_TOKEN" in rawConfig.vars));
});

// Runs `node scripts/celld.ts deploy` in a copy of the project's config, with a fake celld that logs its arguments.
function deploy(env: Record<string, string>) {
	const dir = mkdtempSync(join(tmpdir(), "maywind-celld-"));
	copyFileSync("wrangler.jsonc", join(dir, "wrangler.jsonc"));
	const calls = join(dir, "calls");
	writeFileSync(join(dir, "celld"), `#!/bin/sh\necho "$@" >> "${calls}"\n`);
	chmodSync(join(dir, "celld"), 0o755);
	const run = spawnSync(process.execPath, [resolve("scripts/celld.ts"), "deploy"], {
		cwd: dir,
		encoding: "utf8",
		env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...env },
	});
	const read = (f: string) => {
		try {
			return readFileSync(join(dir, f), "utf8");
		} catch {
			return "";
		}
	};
	return { ...run, calls: read("calls"), config: read("wrangler.celld.json") };
}

test("a deploy writes the config with the token, deploys it, then applies the migrations", () => {
	const run = deploy({ ADMIN_TOKEN: "a-long-random-token" });
	assert.equal(run.status, 0, run.stderr);
	assert.equal(run.calls, "deploy wrangler.celld.json\nd1 migrations apply maywind wrangler.celld.json\n");
	const config = JSON.parse(run.config);
	assert.equal(config.vars.ADMIN_TOKEN, "a-long-random-token");
	assert.equal(config.main, "src/index.ts");
});

// celld has no secret store: the bucket export's S3 key goes in vars beside the token, only when it is set.
test("a deploy passes the export's S3 key from the environment into vars, when it is set", () => {
	const unset = { ADMIN_TOKEN: "a-long-random-token", EXPORT_S3_KEY_ID: "", EXPORT_S3_SECRET: "" };
	const without = JSON.parse(deploy(unset).config) as { vars: Record<string, string> };
	assert.ok(!("EXPORT_S3_KEY_ID" in without.vars) && !("EXPORT_S3_SECRET" in without.vars));
	const run = deploy({ ADMIN_TOKEN: "a-long-random-token", EXPORT_S3_KEY_ID: "AKIDCELLD", EXPORT_S3_SECRET: "sekret" });
	assert.equal(run.status, 0, run.stderr);
	const { vars } = JSON.parse(run.config) as { vars: Record<string, string> };
	assert.deepEqual([vars.EXPORT_S3_KEY_ID, vars.EXPORT_S3_SECRET], ["AKIDCELLD", "sekret"]);
});

// celld has no Workers AI: the agent runs on an OpenAI-compatible provider named in the deploy's environment, its key in
// vars as the token's is.
test("a deploy passes the agent's provider, key and model from the environment into vars, when they are set", () => {
	const unset = { ADMIN_TOKEN: "a-long-random-token", AI_BASE_URL: "", AI_API_KEY: "", AI_MODEL: "" };
	const without = JSON.parse(deploy(unset).config) as { vars: Record<string, string> };
	assert.equal(without.vars.AI_BASE_URL, rawConfig.vars?.AI_BASE_URL);
	assert.equal(without.vars.AI_MODEL, rawConfig.vars?.AI_MODEL);
	assert.ok(!("AI_API_KEY" in without.vars));
	const run = deploy({
		ADMIN_TOKEN: "a-long-random-token",
		AI_BASE_URL: "http://10.0.0.5:11434/v1",
		AI_API_KEY: "sk-celld",
		AI_MODEL: "qwen3:30b",
	});
	assert.equal(run.status, 0, run.stderr);
	const { vars } = JSON.parse(run.config) as { vars: Record<string, string> };
	assert.deepEqual(
		[vars.AI_BASE_URL, vars.AI_API_KEY, vars.AI_MODEL],
		["http://10.0.0.5:11434/v1", "sk-celld", "qwen3:30b"],
	);
});

test("a deploy without ADMIN_TOKEN stops before celld runs", () => {
	const run = deploy({ ADMIN_TOKEN: "" });
	assert.notEqual(run.status, 0);
	assert.match(run.stderr, /ADMIN_TOKEN/);
	assert.equal(run.calls, "");
	assert.equal(run.config, "");
});
