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

test("the run section offers Cloudflare, your own machines with celld, and hosting, side by side", async () => {
	const w = page(),
		d = w.document;
	const plans = [...d.querySelectorAll("#run .plan")];
	assert.deepEqual(
		plans.map((p) => p.querySelector("h3")?.textContent),
		["In your own Cloudflare account", "On your own machines", "Hosted by us"],
	);
	const links = [...plans[1].querySelectorAll("a")].map((a) => a.getAttribute("href"));
	assert.ok(links.includes("https://github.com/denoland/celld"), "names celld");
	assert.ok(links.includes("https://github.com/krzysztofradomski/maywind/blob/main/doc/celld.md"), "links the how-to");
	assert.match(html, /\.plans \{[^}]*repeat\(3,/, "three columns on a wide screen");
	await w.happyDOM.close();
});

test("a link to a section lands on its heading, not on the empty padding above it", () => {
	const rule = html.match(/\n\t\tsection \{([^}]*)\}/)?.[1] ?? "";
	assert.match(rule, /--pad:\s*clamp\(/, "the section's padding has a name");
	assert.match(rule, /padding:\s*var\(--pad\) 0;/, "and is used for the space above and below");
	// The link scrolls to the section's top edge plus this margin: the padding is taken back, less a little air.
	assert.match(rule, /scroll-margin-top:\s*calc\(\d+px - var\(--pad\)\);/);
});

test("the tuning section shows its screenshot across the page, with one card per way to tune", async () => {
	const w = page(),
		d = w.document;
	// The A/B test table is wide and full of small numbers: in a column of a split layout nobody could read it.
	const shot = d.querySelector('#tune .wrap > .shot img[src="shots/tests.webp"]');
	assert.ok(shot, "the screenshot is a direct child of the section, as wide as the page allows");
	assert.ok(d.querySelector("#tune .wrap > .intro h2"), "under the section's heading");
	const cards = [...d.querySelectorAll("#tune .trio article")];
	assert.deepEqual(
		cards.map((c) => c.querySelector("h3")?.textContent),
		["A number you can change", "A test that picks the winner", "Or ask your AI agent"],
	);
	for (const c of cards) {
		assert.ok(c.querySelector("pre")?.textContent.trim(), "each card shows what you type");
		assert.ok(c.querySelector("p")?.textContent.trim(), "and says what it does");
	}
	const lines = cards.map((c) => c.querySelector("pre")?.textContent.trim().split("\n") ?? []);
	assert.deepEqual(
		lines.map((l) => l.length),
		[4, 4, 4],
		"the three snippets are the same height",
	);
	for (const l of lines.flat()) assert.ok(l.length <= 32, `“${l}” is too long for a third of the page`);
	assert.doesNotMatch(html, /\.split\b|\.stack\b/, "the old two-column layout's styles are gone");
	await w.happyDOM.close();
});

test("the page links to the live demo, at the address the hosted app serves it on", async () => {
	const w = page();
	const links = [...w.document.querySelectorAll("a")].filter((link) => /live demo/i.test(link.textContent ?? ""));
	assert.ok(links.length >= 2, "in the navigation and next to the main button");
	// The demo's address is set once, in the hosted environment of wrangler.jsonc.
	const host = readFileSync("wrangler.jsonc", "utf8").match(/"DEMO_HOST":\s*"([a-z0-9.-]+)"/)?.[1];
	assert.ok(host, "the hosted environment names a demo address");
	assert.match(
		readFileSync("wrangler.jsonc", "utf8"),
		new RegExp(`"pattern":\\s*"${host}"`),
		"and routes it to the Worker",
	);
	for (const link of links) assert.equal(link.getAttribute("href"), `https://${host}`);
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
