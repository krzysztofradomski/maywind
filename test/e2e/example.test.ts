// The SDK example page (example/index.html): its own script, run in a DOM with the built SDK against the real Worker.

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { type HTMLElement as PageElement, Window } from "happy-dom";
import { getPlatformProxy } from "wrangler";
import { handle } from "../worker.ts";

let proxy: Awaited<ReturnType<typeof getPlatformProxy<Env>>>, env: Env;
before(async () => {
	proxy = await getPlatformProxy<Env>({ configPath: "wrangler.jsonc", persist: false });
	env = { ...proxy.env, ADMIN_TOKEN: "s3cret", INGEST_URL: "" };
	const sql = readdirSync("migrations")
		.sort()
		.map((f) => readFileSync(`migrations/${f}`, "utf8"))
		.join(";\n")
		.replace(/--.*$/gm, "");
	for (const stmt of sql
		.split(";")
		.map((s) => s.trim())
		.filter(Boolean))
		await env.DB.prepare(stmt).run();
	// The page is wired to the demo game's key.
	await env.DB.prepare(
		"INSERT INTO projects (id, name, created_at, public_key) VALUES ('demo', 'Paper Kites (demo)', 0, 'pk_demo')",
	).run();
	await env.KEYS.put("pk_demo", "demo");
});
after(() => proxy?.dispose());

test("each button on the example page sends what it says, and opting out stops it", async () => {
	const html = readFileSync("example/index.html", "utf8");
	const w = new Window({ url: "http://x/example/" });
	assert.match(html, /<script type="module" src="main\.js"><\/script>/, "the page loads its script from a file");
	w.document.write(html.replace(/<script[\s\S]*?<\/script>/, ""));
	// What the build made of example/main.ts.
	const script = readFileSync("public/example/main.js", "utf8");
	assert.match(script, /import \* as maywind from "\/sdk\/maywind\.js";/, "the page loads the SDK this Maywind serves");

	const real = { fetch: globalThis.fetch, setInterval: globalThis.setInterval };
	const pending = new Set<Promise<Response>>();
	// The page's own window, document, address and storage stand in for the browser's, with no timers and with
	// requests going to the Worker.
	const fromPage = {
		window: w,
		document: w.document,
		location: w.location,
		localStorage: w.localStorage,
		navigator: {},
	};
	for (const [name, value] of Object.entries(fromPage))
		Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
	Object.assign(globalThis, {
		addEventListener: w.addEventListener.bind(w),
		setInterval: () => 0,
		fetch: (url: string | URL, init: RequestInit = {}) => {
			const u = new URL(String(url), "http://x");
			const p = handle(new Request(`http://x${u.pathname}${u.search}`, { method: init.method, body: init.body }), env);
			pending.add(p);
			const forget = () => pending.delete(p);
			void p.then(forget, forget);
			return p;
		},
	});
	const drain = async () => {
		for (let i = 0; i < 4; i++) {
			await new Promise((r) => setImmediate(r));
			while (pending.size) await Promise.allSettled(pending);
		}
	};

	try {
		mkdirSync("test/.build", { recursive: true });
		const file = "test/.build/page.mjs";
		writeFileSync(
			file,
			script.replace(
				'"/sdk/maywind.js"',
				JSON.stringify(`${pathToFileURL(resolve("public/sdk/maywind.js")).href}?example`),
			),
		);
		await import(`${pathToFileURL(resolve(file)).href}?${Date.now()}`);
		await drain();

		const $ = (id: string) => w.document.getElementById(id) as PageElement;
		assert.equal($("opt").textContent, "Opt out");
		assert.match(
			$("log").textContent,
			/config: daily_reward_coins = 100, variant = null/,
			"config arrived (nothing is published in this test, so the fallback shows)",
		);
		for (const id of ["start", "win", "lose", "buy"]) $(id).click();
		assert.equal($("level").textContent, "2", "completing a level moves on");
		$("flush").click();
		await drain();
		assert.match($("log").textContent, /flushed/);

		const rows = (
			await env.DB.prepare(
				"SELECT type, name, status, value, item, currency, version FROM events WHERE project_id = 'demo' ORDER BY ts, rowid",
			).all<{ type: string; name: string | null; status: string | null; value: number | null; version: string }>()
		).results;
		assert.deepEqual(
			rows.map((r) => [r.type, r.name, r.status, r.value]),
			[
				["session_start", null, null, null],
				["progress", "level-01", "start", null],
				["progress", "level-01", "complete", 1200],
				["resource", "coins", "source", 60],
				["progress", "level-02", "fail", null],
				["business", "coin_pack_small", null, 1.99],
				["resource", "coins", "sink", 200],
			],
		);
		assert.ok(rows.every((r) => r.version === "1.1.1"));

		$("opt").click();
		assert.equal($("opt").textContent, "Opt back in");
		$("start").click();
		$("flush").click();
		await drain();
		const count = async () =>
			(await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE project_id = 'demo'").first<{ n: number }>())?.n;
		assert.equal(await count(), rows.length, "nothing is sent while opted out");
		$("opt").click();
		assert.equal($("opt").textContent, "Opt out");
	} finally {
		Object.assign(globalThis, real);
		await w.happyDOM.close();
	}
});
