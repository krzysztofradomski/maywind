// The landing page (site/): everything it links to exists, nothing loads from another origin, and its hero script
// draws the lanes it promises.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { type HTMLElement as PageElement, Window } from "happy-dom";

const html = readFileSync("site/index.html", "utf8");
const page = () => {
	const w = new Window({ url: "https://maywind.app/" });
	w.document.write(html);
	return w;
};

test("every file the landing page uses is in site/, and nothing is loaded from another origin", async () => {
	const w = page();
	const loaded = [
		...w.document.querySelectorAll(
			"script[src], link[rel~=stylesheet], link[rel~=icon], link[rel~=preload], link[rel~=manifest], img[src], source[src], source[srcset], video[src]",
		),
	]
		.flatMap((el) => [
			el.getAttribute("src"),
			el.getAttribute("href"),
			...(el.getAttribute("srcset") ?? "").split(",").map((s) => s.trim().split(" ")[0]),
		])
		.filter((url): url is string => Boolean(url));
	const fromCss = [...html.matchAll(/url\(["']?([^)"']+)["']?\)/g)].map((m) => m[1]);
	assert.ok(loaded.length >= 3, "the page has a script, a stylesheet or font, and images");
	for (const url of [...loaded, ...fromCss]) {
		if (url.startsWith("data:")) continue;
		assert.doesNotMatch(
			url,
			/^(https?:)?\/\//,
			`${url} would be fetched from another origin: visitors' addresses must not reach third parties`,
		);
		assert.ok(existsSync(`site/${url.split(/[?#]/)[0].replace(/^\//, "")}`), `${url} is missing from site/`);
	}
	await w.happyDOM.close();
});

test("in-page links land somewhere, images are described and sized, and the page says what it is", async () => {
	const w = page(),
		d = w.document;
	for (const a of d.querySelectorAll('a[href^="#"]')) {
		const id = a.getAttribute("href")?.slice(1);
		if (id) assert.ok(d.getElementById(id), `#${id} has nothing to scroll to`);
	}
	for (const id of ["see", "tune", "run"]) assert.ok(d.getElementById(id), `section #${id}`);
	for (const img of d.querySelectorAll("img")) {
		assert.ok(img.getAttribute("alt")?.trim(), `${img.getAttribute("src")} needs alt text`);
		assert.ok(
			img.getAttribute("width") && img.getAttribute("height"),
			`${img.getAttribute("src")} needs a size, so the page does not jump as it loads`,
		);
	}
	assert.equal(d.documentElement.getAttribute("lang"), "en");
	assert.ok(d.title.length > 10 && d.title.length < 70, `title length ${d.title.length}`);
	const description = d.querySelector('meta[name="description"]')?.getAttribute("content") ?? "";
	assert.ok(description.length > 50 && description.length < 200, `description length ${description.length}`);
	assert.ok(d.querySelector('meta[name="viewport"]'));
	assert.equal(d.querySelectorAll("h1").length, 1, "one main heading");
	await w.happyDOM.close();
});

test("addresses shown to developers avoid the words ad blockers match", () => {
	const urls = [...html.matchAll(/https?:\/\/[^\s"'<>)]+/g)]
		.map((m) => m[0])
		.filter((u) => !/github\.com|w3\.org|cloudflare\.com/.test(u));
	for (const u of urls) assert.doesNotMatch(u, /analytics|telemetry|track/i, u);
	assert.match(readFileSync("wrangler.site.jsonc", "utf8"), /"directory":\s*"\.\/site"/);
});

test("the hero script labels a lane per level and marks the one where players drop", async () => {
	const w = new Window({ url: "https://maywind.app/" });
	w.document.body.innerHTML = '<canvas id="wind"></canvas><div id="lanes"></div>';
	// A drawing surface that accepts every call and every setting, and draws nowhere.
	const ink: Record<string | symbol, unknown> = new Proxy<Record<string | symbol, unknown>>(
		{},
		{
			get: (t, k) => t[k] ?? (() => ink),
			set: (t, k, v) => {
				t[k] = v;
				return true;
			},
		},
	);
	Object.defineProperty(w.HTMLCanvasElement.prototype, "getContext", { value: () => ink });
	const globals = {
		document: w.document,
		getComputedStyle: w.getComputedStyle.bind(w),
		MutationObserver: w.MutationObserver,
		devicePixelRatio: 1,
		matchMedia: () => ({ matches: true }), // reduced motion: the script must then start no timers
		ResizeObserver: class {
			observe() {}
			disconnect() {}
		},
		requestAnimationFrame: () => 0,
		cancelAnimationFrame: () => {},
		setInterval: () => assert.fail("no timers when motion is reduced"),
		setTimeout: () => assert.fail("no timers when motion is reduced"),
	};
	// oxlint-disable-next-line typescript/no-implied-eval -- runs the built landing script as a browser would, with these globals
	new Function(...Object.keys(globals), readFileSync("site/hero.js", "utf8"))(...Object.values(globals));
	const lanes = [...w.document.querySelectorAll("#lanes .lane")] as PageElement[];
	assert.deepEqual(
		lanes.map((l) => l.textContent),
		[
			"Level 1100%",
			"Level 297%",
			"Level 394%",
			"Level 490%",
			"Level 586%",
			"Level 682%",
			"Level 747%",
			"Level 844%",
			"Level 941%",
		],
	);
	assert.deepEqual(
		lanes.filter((l) => l.querySelector("b.drop")).map((l) => l.querySelector("span")?.textContent),
		["Level 7"],
		"the drop after level 6 is marked",
	);
	const tops = lanes.map((l) => parseFloat(l.style.top));
	assert.ok(
		tops.every((t, i) => i === 0 || t < tops[i - 1]),
		"later levels sit higher",
	);
	await w.happyDOM.close();
});
