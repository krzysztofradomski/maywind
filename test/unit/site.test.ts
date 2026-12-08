// The website (site/, built from content/ by scripts/site.ts): every page has what a search engine and a visitor
// need, every internal link lands, nothing loads from another origin, and the landing page's hero script draws the
// lanes it promises.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type HTMLElement as PageElement, Window } from "happy-dom";
import { buildSite, checkLinks, navigation, type Page, readPage, render, zip } from "../../scripts/site.ts";

// The build has run before the tests (pnpm test builds first); this builds the site again for its result.
const result = await buildSite();
const facts: Record<string, unknown> = JSON.parse(readFileSync("content/facts.json", "utf8"));
const layout = readFileSync("content/_layout.html", "utf8");
const html = readFileSync("site/index.html", "utf8");

/** Every built page, by its address: site/docs/index.html is /docs/. */
const built = (dir = "site", at = "/"): Map<string, string> => {
	const out = new Map<string, string>();
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.isDirectory()) for (const [k, v] of built(join(dir, entry.name), `${at}${entry.name}/`)) out.set(k, v);
		else if (entry.name === "index.html") out.set(at, readFileSync(join(dir, entry.name), "utf8"));
	}
	return out;
};
const pages = built();
const fake = (body: string, more: Partial<Page> = {}): Page => ({
	path: "/docs/test/",
	title: "A test page",
	description: "A page made up for a test.",
	section: "Getting started",
	body,
	...more,
});
const nav = navigation([fake("")]);
/** The visible text of a page, tags dropped and spaces joined, as a reader (or a search engine) sees it. */
const text = (h: string) =>
	h
		.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/&#39;|&apos;/g, "'")
		.replace(/\s+/g, " ");

test("every page has one h1, a title, a description of at most 160 characters, a canonical address and OG tags", async () => {
	assert.ok(result.pages >= 8, `${result.pages} pages built`);
	assert.equal(pages.size, result.pages, "every page the build counts is in site/");
	for (const [path, h] of pages) {
		const w = new Window({ url: `https://maywind.app${path}` });
		w.document.write(h);
		const d = w.document;
		assert.equal(d.querySelectorAll("h1").length, 1, `${path}: one h1`);
		assert.ok(d.title.trim().length > 0, `${path}: a title`);
		const description = d.querySelector('meta[name="description"]')?.getAttribute("content") ?? "";
		assert.ok(description.length > 20 && description.length <= 160, `${path}: description of ${description.length}`);
		assert.equal(d.querySelector('link[rel="canonical"]')?.getAttribute("href"), `https://maywind.app${path}`, path);
		for (const og of ["og:title", "og:description", "og:url", "og:image", "og:type"])
			assert.ok(d.querySelector(`meta[property="${og}"]`)?.getAttribute("content"), `${path}: ${og}`);
		assert.equal(d.documentElement.getAttribute("lang"), "en", path);
		assert.ok(d.querySelector('meta[name="viewport"]'), `${path}: viewport`);
		// Both themes: the stylesheet holds both palettes and the script picks one before first paint.
		assert.ok(d.querySelector('link[rel="stylesheet"][href="/site.css"]'), `${path}: the site stylesheet`);
		assert.ok(d.querySelector("head script[src='/site.js']:not([defer]):not([async])"), `${path}: theme set early`);
		assert.ok(d.querySelector("button.theme-toggle"), `${path}: a theme switch`);
		await w.happyDOM.close();
	}
	const css = readFileSync("site/site.css", "utf8");
	assert.match(css, /:root\s*\{[^}]*color-scheme: light/, "a light palette");
	assert.match(css, /:root\[data-theme="dark"\]\s*\{[^}]*color-scheme: dark/, "a dark palette");
});

test("no internal link or anchor is broken", () => {
	assert.deepEqual(result.broken, []);
	// And the checker would see one: a missing page, a missing heading, and a missing file.
	const broken = checkLinks(
		new Map([
			["/", '<a href="/docs/">ok</a><a href="/nope/">x</a><a href="#here">ok</a><h2 id="here">Here</h2>'],
			["/docs/", '<a href="/#there">x</a><a href="../#here">ok</a><img src="/missing.webp"><a href="/llms.txt">ok</a>'],
			["/llms.txt", ""],
			["/fine/", '<a href="https://example.com/nope/">ok</a><a href="mailto:x@y.z">ok</a>'],
		]),
	);
	assert.deepEqual(broken, ["/ → /nope/", "/docs/ → /#there", "/docs/ → /missing.webp"]);
});

test("an unresolved or empty fact fails the build, and a known one is written in", () => {
	assert.throws(() => render(fake("{{fact:nope}}"), layout, nav, {}), /fact:nope/);
	assert.throws(() => render(fake("Hi {{fact:empty}}"), layout, nav, { empty: "" }), /fact:empty/);
	assert.throws(() => render(fake("ok", { description: "{{fact:nope}}" }), layout, nav, {}), /fact:nope/);
	assert.match(
		render(fake("Write to {{fact:contact_general}}."), layout, nav, facts),
		/Write to <a href="mailto:hello@maywind\.app">hello@maywind\.app<\/a>\./,
	);
});

test("no external scripts, no cookies, no inline scripts except ld+json", () => {
	assert.doesNotMatch(
		readFileSync("site/site.js", "utf8"),
		/document\.cookie|https?:\/\//,
		"the site script sets no cookies and asks no other origin",
	);
	for (const [path, h] of pages) {
		for (const [tag] of h.matchAll(/<script\b[^>]*>/g)) {
			// ld+json is data for search engines, never run: the one script a page may carry inside it.
			if (/type="application\/ld\+json"/.test(tag)) continue;
			assert.match(tag, /\ssrc="\/[a-z]/, `${path}: ${tag} loads a file of this site`);
		}
		assert.doesNotMatch(h, /\son[a-z]+\s*=/i, `${path}: no inline event handlers`);
		for (const [, url] of h.matchAll(/\s(?:src|srcset|poster|data)="([^"]+)"/g))
			assert.doesNotMatch(url, /^(https?:)?\/\//, `${path}: ${url} would be fetched from another origin`);
		for (const [tag] of h.matchAll(/<link\b[^>]*>/g))
			if (/rel="(stylesheet|preload|icon|manifest|modulepreload|prefetch|preconnect|dns-prefetch)"/.test(tag))
				assert.doesNotMatch(tag, /href="(https?:)?\/\//, `${path}: ${tag}`);
	}
});

test("the landing page gets the shared header and footer", () => {
	assert.doesNotMatch(html, /<!--#(header|footer)-->/, "both slots are filled");
	const part = (h: string, tag: string) =>
		h.match(new RegExp(`<${tag} class="site-${tag}"[\\s\\S]*?</${tag}>`))?.[0].replace(/ aria-current="page"/g, "");
	for (const tag of ["header", "footer"]) {
		const landing = part(html, tag);
		assert.ok(landing, `the landing page has the site ${tag}`);
		assert.equal(landing, part(pages.get("/docs/") ?? "", tag), `the same ${tag} as the docs`);
	}
	assert.match(html, /<section id="see">/, "and keeps its own body");
});

test("the navigation lists only pages that exist, and the status link lands on the self-hosting docs", () => {
	const header = html.match(/<header class="site-header"[\s\S]*?<\/header>/)?.[0] ?? "";
	const footer = html.match(/<footer class="site-footer"[\s\S]*?<\/footer>/)?.[0] ?? "";
	for (const [, href] of `${header}${footer}`.matchAll(/href="(\/[^"#]*)/g))
		assert.ok(pages.has(href) || existsSync(`site${href}`), `${href} is linked and exists`);
	assert.match(header, /href="\/docs\/"/, "the docs are in the header");
	assert.match(
		footer,
		/href="\/docs\/self-hosting\/#status-page"[^>]*>Status</,
		"Status goes to the status page section",
	);
	// A page that isn't written yet is left out, never shown as coming soon.
	const few = navigation([fake("", { path: "/docs/", title: "Docs" })]);
	const out = render(fake("", { path: "/docs/" }), layout, few, facts);
	assert.doesNotMatch(out, /href="\/pricing\/"|href="\/faq\/"/);
	assert.match(out, /href="\/docs\/"/);
});

test("legal pages say Draft until a lawyer has reviewed them", () => {
	const terms = fake("The terms.", { path: "/legal/terms/", section: "Legal", title: "Terms" });
	assert.match(render(terms, layout, nav, { ...facts, legal_reviewed: false }), /class="draft"[^>]*>[\s\S]*?Draft/);
	assert.doesNotMatch(render(terms, layout, nav, { ...facts, legal_reviewed: true }), /class="draft"/);
	assert.doesNotMatch(render(fake("Docs."), layout, nav, facts), /class="draft"/, "other pages are not drafts");
});

test("a comparison page needs the date it was checked and its sources", () => {
	const page = fake("Maywind and them.", { path: "/compare/them/", section: "Compare" });
	assert.throws(() => render(page, layout, nav, facts), /checked/);
	assert.throws(() => render({ ...page, checked: "2026-12-03" }, layout, nav, facts), /sources/);
	const out = render({ ...page, checked: "2026-12-03", sources: ["https://example.com/pricing"] }, layout, nav, facts);
	assert.match(out, /Checked on 2026-12-03/);
	assert.match(out, /href="https:\/\/example\.com\/pricing"/);
});

test("no page calls Maywind open source", () => {
	// Maywind is source-available (FSL-1.1-MIT). The words may describe someone else's project, each named here.
	const allowed = ["celld , Deno's open-source runtime for Workers apps"];
	for (const [path, h] of pages) {
		let t = text(h);
		for (const a of allowed) t = t.replaceAll(a, "");
		assert.doesNotMatch(t, /open[\s-]source/i, `${path} says "open source"`);
	}
	assert.match(text(html), /celld , Deno's open-source runtime/, "the allowed sentence is still there to allow");
});

test("pages are written in Markdown with front matter; headings get anchors and tables scroll", () => {
	const dir = mkdtempSync(join(tmpdir(), "maywind-site-"));
	const file = join(dir, "page.md");
	writeFileSync(
		file,
		"---\ntitle: Funnels\ndescription: Where players stop.\nsection: Analysis\norder: 3\nsources:\n- https://a.example\n- https://b.example\n---\n\n## Make a funnel\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
	);
	const page = readPage(file, dir);
	assert.deepEqual(
		{ ...page, body: page.body.trim() },
		{
			path: "/page/",
			title: "Funnels",
			description: "Where players stop.",
			section: "Analysis",
			order: 3,
			sources: ["https://a.example", "https://b.example"],
			body: "## Make a funnel\n\n| a | b |\n| - | - |\n| 1 | 2 |",
		},
	);
	writeFileSync(file, "---\ntitle: x\ntypo: y\n---\n");
	assert.throws(() => readPage(file, dir), /typo/, "an unknown key is a mistake");
	const out = render(page, layout, nav, facts);
	assert.match(out, /<h2 id="make-a-funnel">/);
	assert.match(out, /<div class="table"><table>/);
	assert.match(readFileSync("site/site.css", "utf8"), /\.table\s*\{[^}]*overflow-x: auto/);
});

test("an FAQ page carries its questions as FAQPage data for search engines", () => {
	const faq = fake("## About\n\n### What is it?\n\nGame analytics </script> you run.\n\n### Is it free?\n\nYes.\n", {
		path: "/faq/",
		faq: true,
	});
	const out = render(faq, layout, nav, facts);
	const json = out.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? "";
	assert.doesNotMatch(json, /<\//, "the data cannot close its script element");
	const data: { "@type": string; mainEntity: { name: string; acceptedAnswer: { text: string } }[] } = JSON.parse(json);
	assert.equal(data["@type"], "FAQPage");
	assert.deepEqual(
		data.mainEntity.map((q) => [q.name, q.acceptedAnswer.text]),
		[
			["What is it?", "Game analytics </script> you run."],
			["Is it free?", "Yes."],
		],
	);
});

test("the build can pack files into a zip, for the press kit", () => {
	const dir = mkdtempSync(join(tmpdir(), "maywind-zip-"));
	const file = join(dir, "kit.zip");
	writeFileSync(
		file,
		zip([
			{ name: "logo.svg", data: Buffer.from("<svg/>") },
			{ name: "shots/overview.webp", data: readFileSync("site/shots/overview.webp") },
		]),
	);
	assert.match(execFileSync("unzip", ["-t", file], { encoding: "utf8" }), /No errors detected/);
	assert.deepEqual(execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).trim().split("\n"), [
		"logo.svg",
		"shots/overview.webp",
	]);
});

test("the site script sets the theme, opens the menu, adds copy buttons and searches the docs", async () => {
	const w = new Window({ url: "https://maywind.app/docs/" });
	w.document.write(render(fake("```sh\nnpm i maywind\n```\n", { path: "/docs/" }), layout, nav, facts));
	const store = new Map([["mw_theme", "dark"]]);
	const copied: string[] = [];
	const index = [
		{ title: "Funnels", path: "/docs/funnels/", section: "Analysis", text: "Where players stop playing." },
		{ title: "Retention", path: "/docs/retention/", section: "Analysis", text: "Who comes back." },
	];
	const globals = {
		document: w.document,
		localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
		matchMedia: () => ({ matches: false }),
		navigator: { clipboard: { writeText: async (s: string) => void copied.push(s) } },
		fetch: async (url: string) => {
			assert.equal(url, "/search-index.json");
			return { ok: true, json: async () => index };
		},
	};
	// oxlint-disable-next-line typescript/no-implied-eval -- runs the built site script as a browser would, with these globals
	new Function(...Object.keys(globals), readFileSync("site/site.js", "utf8"))(...Object.values(globals));
	const d = w.document;
	assert.equal(d.documentElement.dataset.theme, "dark", "the stored theme, before first paint");
	d.querySelector<PageElement>("button.theme-toggle")?.click();
	assert.equal(d.documentElement.dataset.theme, "light");
	assert.equal(store.get("mw_theme"), "light", "and remembered");

	const toggle = d.querySelector<PageElement>("button.menu-toggle");
	toggle?.click();
	assert.equal(toggle?.getAttribute("aria-expanded"), "true", "the collapsed menu opens");

	const copy = d.querySelector<PageElement>("pre button.copy");
	assert.ok(copy, "a copy button on the code block");
	copy.click();
	await new Promise((r) => setTimeout(r, 0));
	assert.deepEqual(copied, ["npm i maywind"]);

	const form = d.querySelector<PageElement>("form.docs-search");
	assert.ok(form && !form.hidden, "search shows once the script runs");
	const input = d.querySelector<PageElement & { value: string }>("form.docs-search input");
	assert.ok(input);
	input.value = "players stop";
	input.dispatchEvent(new w.Event("input"));
	await new Promise((r) => setTimeout(r, 10));
	assert.deepEqual(
		[...d.querySelectorAll("form.docs-search .results a")].map((a) => a.getAttribute("href")),
		["/docs/funnels/"],
	);
	await w.happyDOM.close();
});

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
