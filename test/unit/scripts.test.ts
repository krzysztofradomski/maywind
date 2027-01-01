// The project's scripts: what the build writes, and what create-project asks wrangler to do.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

test("the build writes everything the Worker serves", () => {
	// `pnpm test` runs the build first; these are its outputs.
	for (const f of [
		"public/index.html",
		"public/theme.js",
		"public/_headers",
		"public/assets/main.js",
		"public/assets/main.css",
		"public/sdk/maywind.js",
		"public/sdk/maywind.d.ts",
		"public/example/index.html",
		"public/example/main.js",
		"public/status/index.html",
		"public/status/main.js",
		"public/demo-data/index.json",
		"public/demo-data/30-all.json",
		"site/hero.js",
		"site/fonts/geist.woff2",
	]) {
		assert.ok(existsSync(f) && statSync(f).size > 0, `${f} was not built`);
	}
	const page = readFileSync("public/index.html", "utf8");
	assert.match(page, /<script type="module"[^>]* src="\/assets\/main\.js">/);
	assert.match(page, /<link rel="stylesheet"[^>]* href="\/assets\/main\.css">/);
	assert.ok(
		page.indexOf('src="/theme.js"') < page.indexOf("/assets/main.css"),
		"the theme is set before the stylesheet loads",
	);
	assert.doesNotMatch(
		readFileSync("site/hero.js", "utf8"),
		/^\s*(import|export)\s/m,
		"the landing script is a classic script, so the page opens from disk",
	);
	const types = readFileSync("public/sdk/maywind.d.ts", "utf8");
	for (const name of [
		"init",
		"progress",
		"design",
		"purchase",
		"earn",
		"spend",
		"ad",
		"error",
		"config",
		"onConfig",
		"variant",
		"optOut",
		"isOptedOut",
		"installId",
		"flush",
		"ready",
	]) {
		assert.match(types, new RegExp(`export (declare )?(function|const) ${name}\\b`), `the SDK's types declare ${name}`);
	}
	// About 7.5 KB compressed, with bot detection, slower retries, config on return and the first visit's source.
	assert.ok(gzipSync(readFileSync("public/sdk/maywind.js")).byteLength < 8000, "the SDK stays small");
});

test("the project's own code is TypeScript: no JavaScript files, no scripts written inside pages", () => {
	const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" }).trim().split("\n");
	assert.deepEqual(
		tracked.filter((f) => /\.(js|mjs|cjs|jsx)$/.test(f)),
		[],
		"write it as .ts or .tsx; the build makes the JavaScript",
	);
	for (const page of tracked.filter((f) => f.endsWith(".html")))
		assert.doesNotMatch(
			readFileSync(page, "utf8"),
			// The one script without src a page may hold is application/ld+json: data for search engines that no
			// browser runs (the FAQ's questions, for example).
			/<script(?![^>]*\bsrc=)(?![^>]*\btype="application\/ld\+json")[^>]*>|\son[a-z]+\s*=/i,
			`${page}: scripts live in .ts files, loaded with src`,
		);
});

test("deploy:site runs the whole build, whose site checks fail it, before it deploys", () => {
	const pkg: { scripts: Record<string, string>; c8: { include: string[] } } = JSON.parse(
		readFileSync("package.json", "utf8"),
	);
	assert.equal(pkg.scripts["deploy:site"], "pnpm run build && wrangler deploy -c wrangler.site.jsonc");
	assert.ok(pkg.c8.include.includes("scripts/site.ts"), "coverage measures the site builder");
	assert.match(pkg.scripts.build, /^node scripts\/build\.ts && /, "the build runs scripts/build.ts first");
	const build = readFileSync("scripts/build.ts", "utf8");
	// buildSite throws on a page that breaks the site's rules (checkPages); a broken link fails the build here.
	assert.match(build, /const site = await buildSite\(\);\nif \(site\.broken\.length\) throw /);
	assert.match(
		readFileSync("scripts/site.ts", "utf8"),
		/const problems = checkPages\(html\);\n\tif \(problems\.length\) throw /,
	);
});

// A stand-in for pnpm that writes down how it was called, so the script runs without touching any database.
function fakePnpm() {
	const dir = mkdtempSync(join(tmpdir(), "maywind-scripts-"));
	const log = join(dir, "calls.log");
	writeFileSync(join(dir, "pnpm"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${log}"\n`);
	chmodSync(join(dir, "pnpm"), 0o755);
	return {
		env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
		calls: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []),
	};
}

test("create-project adds the game to D1 and its key to KV, locally unless told otherwise", () => {
	const local = fakePnpm();
	const out = execFileSync("node", ["scripts/create-project.ts", "Kite's Edge"], { env: local.env, encoding: "utf8" });
	const [, id, key] = out.match(/project_id: (p_[0-9a-f]{12})\nkey:\s+(pk_[\w-]{24})/) ?? [];
	assert.ok(id && key, out);
	const [insert, put] = local.calls();
	assert.match(insert, /^exec wrangler d1 execute DB --local --command INSERT INTO projects/);
	assert.ok(
		insert.includes(`'${id}', 'Kite''s Edge', `) && insert.includes(`'${key}')`),
		"the name's quote is doubled, so it cannot end the SQL string",
	);
	assert.equal(put, `exec wrangler kv key put ${key} ${id} --binding KEYS --local`);

	const remote = fakePnpm();
	execFileSync("node", ["scripts/create-project.ts", "Far Away", "--remote"], { env: remote.env, encoding: "utf8" });
	assert.ok(remote.calls().every((c) => c.includes("--remote") && !c.includes("--local")));
});

test("create-project without a name explains itself and changes nothing", () => {
	const fake = fakePnpm();
	const run = spawnSync("node", ["scripts/create-project.ts"], { env: fake.env, encoding: "utf8" });
	assert.equal(run.status, 1);
	assert.match(run.stderr, /usage: pnpm create-project "Game name"/);
	assert.deepEqual(fake.calls(), []);
});
