// The website (site/, built from content/ by scripts/site.ts): every page has what a search engine and a visitor
// need, every internal link lands, nothing loads from another origin, and the landing page's hero script draws the
// lanes it promises.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { type HTMLElement as PageElement, Window } from "happy-dom";
import {
	buildSite,
	checkLinks,
	checkPages,
	codeFacts,
	landing,
	mcpToolTable,
	metricsPage,
	navigation,
	type Page,
	REPO_DOCS,
	readPage,
	render,
	repoDoc,
	served,
	zip,
} from "../../scripts/site.ts";
import {
	EVENT_TYPES,
	MAX_DETAIL,
	MAX_EVENTS,
	MAX_EXPERIMENTS,
	MAX_FIELD_TEXT,
	MAX_FIELDS,
	MAX_MESSAGE,
	MAX_QUEUE,
	problem,
	STATUS,
} from "../../sdk/wire.ts";
import { GROUPS, METRICS } from "../../src/catalogue.ts";
import { needsEveryGame, ROUTES, refusesTokens } from "../../src/routes.ts";
import { TOOLS } from "../../src/tools.ts";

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
/** Every Markdown file under a folder. */
const walkMd = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
		e.isDirectory() ? walkMd(join(dir, e.name)) : e.name.endsWith(".md") ? [join(dir, e.name)] : [],
	);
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
		.replace(/&quot;/g, '"')
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&amp;/g, "&")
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

test("a page removed from content/ is gone from site/ after the next build", async () => {
	const source = "content/docs/zz-stale-output-test.md";
	const built = "site/docs/zz-stale-output-test/index.html";
	writeFileSync(
		source,
		"---\ntitle: Stale output\ndescription: A page made for a test, and removed by it.\nsection: Data\n---\n\nHi.\n",
	);
	try {
		await buildSite();
		assert.ok(existsSync(built), "the page is built");
		assert.ok(existsSync("site/docs/zz-stale-output-test.md"), "with its Markdown copy");
	} finally {
		rmSync(source, { force: true });
	}
	await buildSite();
	assert.ok(!existsSync(built), "the page is gone");
	assert.ok(!existsSync("site/docs/zz-stale-output-test.md"), "and its Markdown copy");
	assert.ok(!existsSync("site/docs/zz-stale-output-test"), "and its folder");
	assert.ok(existsSync("site/site.css") && existsSync("site/hero.ts"), "while the files the build didn't write stay");
});

test("the link check counts only files the site serves: what .assetsignore drops is not there to link to", () => {
	const ignore = readFileSync("site/.assetsignore", "utf8");
	assert.match(ignore, /^\.DS_Store$/m, "macOS folder notes are never served");
	assert.deepEqual(
		served(["/site.ts", "/site.css", "/.built", "/.DS_Store", "/shots/.DS_Store", "/hero.js", "/shots/a.webp"], ignore),
		["/site.css", "/hero.js", "/shots/a.webp"],
	);
	assert.deepEqual(served(["/a/b.txt", "/b.txt", "/c/d.txt"], "# a note\n/b.txt\nc/\n"), ["/a/b.txt"]);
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

test("a fact written into HTML is escaped: in the layout, the landing page and a page's text", () => {
	const odd = { ...facts, maintainer: '<b class="x">Kim</b> & co' };
	const shown = "&lt;b class=&quot;x&quot;&gt;Kim&lt;/b&gt; &amp; co";
	const withSlot = layout.replace("</main>", "<p>By {{fact:maintainer}}</p></main>");
	assert.ok(render(fake("x"), withSlot, nav, odd).includes(`<p>By ${shown}</p>`), "in the layout");
	const home = landing(`<!--#header--><p>By {{fact:maintainer}}</p><!--#footer-->`, layout, nav, odd);
	assert.ok(home.includes(`<p>By ${shown}</p>`), "on the landing page");
	const body = render(fake("By {{fact:maintainer}}."), layout, nav, odd);
	assert.doesNotMatch(body, /<b class="x">/, "in a page's text");
});

test("no external scripts, no cookies, no inline scripts except ld+json: the build checks every page", () => {
	assert.doesNotMatch(
		readFileSync("site/site.js", "utf8"),
		/document\.cookie|https?:\/\//,
		"the site script sets no cookies and asks no other origin",
	);
	// The build refuses a page that breaks a rule (checkPages), so the built pages pass it.
	assert.deepEqual(checkPages(pages), []);
	const ok = '<a href="/x/">x</a><h1>One</h1>';
	const bad = (h: string) =>
		checkPages(
			new Map([
				["/", ok],
				["/x/", `${h}<h1>X</h1><a href="/">home</a>`],
			]),
		);
	assert.deepEqual(
		checkPages(
			new Map([
				["/", ok],
				["/x/", '<h1>X</h1><a href="/">home</a>'],
			]),
		),
		[],
	);
	assert.match(bad("<script>alert(1)</script>").join(), /\/x\/: <script> is not a file of this site/);
	assert.deepEqual(bad('<script type="application/ld+json">{}</script>'), [], "ld+json is data, never run");
	assert.match(bad('<script src="https://cdn.example/x.js"></script>').join(), /not a file of this site/);
	assert.match(bad('<img src="//cdn.example/x.png" alt="">').join(), /another origin/);
	assert.match(bad('<link rel="stylesheet" href="https://cdn.example/x.css">').join(), /another origin/);
	assert.match(bad('<button onclick="x()">x</button>').join(), /inline event handler/);
	assert.deepEqual(bad("<p>&lt;div onclick=&quot;x()&quot;&gt;</p>"), [], "escaped text is not a handler");
});

test("no page calls Maywind open source: the build checks every page", () => {
	// Maywind is source-available (FSL-1.1-MIT). The words may describe someone else's project, each allowed in the build.
	const one = (h: string) => checkPages(new Map([["/", `<h1>Maywind</h1>${h}<a href="/">home</a>`]]));
	assert.match(one("<p>Maywind is open source.</p>").join(), /says "open source"/);
	assert.match(one("<p>An Open-Source tool</p>").join(), /says "open source"/);
	assert.deepEqual(one("<p>celld is an open-source daemon from Deno that runs it</p>"), [], "celld is someone else's");
	assert.match(text(html), /celld , Deno's open-source runtime/, "the allowed sentence is still there to allow");
});

test("every page has one h1 and is linked from another page: the build checks", () => {
	const two = checkPages(new Map([["/", '<h1>A</h1><h1>B</h1><a href="/">x</a>']]));
	assert.match(two.join(), /\/: 2 h1 elements/);
	const orphan = checkPages(
		new Map([
			["/", '<h1>Home</h1><a href="/docs/">Docs</a>'],
			["/docs/", '<h1>Docs</h1><a href="/">Home</a>'],
			["/lost/", '<h1>Lost</h1><a href="/">Home</a>'],
		]),
	);
	assert.deepEqual(orphan, ["/lost/: no other page links to it"]);
});

test("raw HTML in Markdown is shown as text, and a link may only go to this site, http(s) or mailto", () => {
	const out = render(fake('Hi <b>there</b> <script>x()</script>\n\n<div onclick="x()">y</div>\n'), layout, nav, facts);
	const body = out.match(/<main[\s\S]*<\/main>/)?.[0] ?? "";
	assert.doesNotMatch(body, /<b>|<script>x|<div onclick/);
	assert.match(body, /&lt;b&gt;there&lt;\/b&gt;/);
	for (const href of [
		"javascript:alert(1)",
		"JavaScript:alert(1)",
		"vbscript:x",
		"data:text/html,x",
		"file:///etc/passwd",
	]) {
		assert.throws(() => render(fake(`[x](${href})`), layout, nav, facts), /link/, href);
		assert.throws(() => render(fake(`![x](${href})`), layout, nav, facts), /link/, href);
	}
	for (const href of ["https://example.com/", "http://example.com/", "mailto:a@b.c", "/docs/", "#here", "../x/", "x/"])
		assert.doesNotThrow(() => render(fake(`[x](${href})`), layout, nav, facts), href);
	// The agent's note reads as its words, where it was once a <summary> element that swallowed the rest of the page.
	assert.ok(text(pages.get("/docs/ai/agent/") ?? "").includes("The audit log shows the person, not the agent."));
	assert.doesNotMatch(pages.get("/docs/ai/agent/") ?? "", /<summary>(?!Docs pages)/);
});

test("site/_headers sets a content security policy and the safe defaults on every address", () => {
	assert.ok(existsSync("site/_headers"), "site/_headers");
	// git check-ignore answers 1 for a path it does not ignore.
	assert.equal(spawnSync("git", ["check-ignore", "-q", "site/_headers"]).status, 1, "a source file, not git-ignored");
	const rules = readFileSync("site/_headers", "utf8");
	const all = rules.match(/^\/\*\n((?:[ \t]+.+\n?)+)/m)?.[1] ?? "";
	const header = (name: string) => all.match(new RegExp(`^\\s+${name}: (.+)$`, "m"))?.[1].trim();
	const csp = header("Content-Security-Policy") ?? "";
	const directive = (name: string) =>
		csp
			.split(";")
			.map((d) => d.trim())
			.find((d) => d.startsWith(`${name} `));
	assert.equal(directive("default-src"), "default-src 'self'");
	assert.equal(directive("script-src"), "script-src 'self'", "scripts only from this site's files");
	// Inline styles are allowed only while a page has one.
	const inline = [...pages.values()].some((h) => /\sstyle="|<style[\s>]/.test(h));
	assert.equal(directive("style-src"), inline ? "style-src 'self' 'unsafe-inline'" : "style-src 'self'");
	// The favicon is a data: image in every page's head.
	assert.equal(directive("img-src"), "img-src 'self' data:");
	assert.equal(header("X-Content-Type-Options"), "nosniff");
	assert.equal(header("Referrer-Policy"), "strict-origin-when-cross-origin");
	assert.equal(directive("frame-ancestors"), "frame-ancestors 'none'", "no other site frames the landing page");
	assert.equal(header("Strict-Transport-Security"), "max-age=31536000");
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

test("the navigation lists only pages that exist, and the status link lands on the hosted status page", () => {
	const header = html.match(/<header class="site-header"[\s\S]*?<\/header>/)?.[0] ?? "";
	const footer = html.match(/<footer class="site-footer"[\s\S]*?<\/footer>/)?.[0] ?? "";
	for (const [, href] of `${header}${footer}`.matchAll(/href="(\/[^"#]*)/g))
		assert.ok(pages.has(href) || existsSync(`site${href}`), `${href} is linked and exists`);
	assert.match(header, /href="\/docs\/"/, "the docs are in the header");
	assert.match(
		footer,
		/href="https:\/\/status\.maywind\.app\/status\/"[^>]*>Status</,
		"Status goes to the hosted status page",
	);
	// A page that isn't written yet is left out, never shown as coming soon.
	const few = navigation([fake("", { path: "/docs/", title: "Docs" })]);
	const out = render(fake("", { path: "/docs/" }), layout, few, facts);
	assert.doesNotMatch(out, /href="\/pricing\/"|href="\/faq\/"/);
	assert.match(out, /href="\/docs\/"/);
});

test("the header's Live demo opens in a new tab, and other header links don't", () => {
	const header = html.match(/<header class="site-header"[\s\S]*?<\/header>/)?.[0] ?? "";
	const demo = header.match(/<a [^>]*>Live demo<\/a>/)?.[0] ?? "";
	assert.match(demo, /target="_blank"/);
	assert.match(demo, /rel="noopener"/);
	assert.equal(header.match(/target="_blank"/g)?.length, 1, "only the demo");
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

test("every page that gives the web SDK's size gives the size of the file the build makes", () => {
	const kb = Math.round(gzipSync(readFileSync("public/sdk/maywind.js")).length / 1000);
	// The changelog says what the size was on the day of an entry.
	const claims = [
		...[...pages].filter(([path]) => path !== "/changelog/"),
		["README.md", readFileSync("README.md", "utf8")] as const,
	].flatMap(([path, text]) =>
		[...text.matchAll(/(\d+)(?:&nbsp;|\s)KB\s(?:compressed|script)/g)].map((m) => `${path}: ${m[1]}`),
	);
	assert.ok(claims.length >= 6, "the landing page, the FAQ, the docs and the README give it");
	assert.deepEqual(
		claims.filter((c) => !c.endsWith(`: ${kb}`)),
		[],
	);
});

test("the settings page lists every secret the agent and the export read", () => {
	const page = pages.get("/docs/self-hosting/settings/") ?? "";
	const secrets = page.slice(page.indexOf('id="secrets"'), page.indexOf('id="variables"'));
	for (const name of ["ADMIN_TOKEN", "AI_API_KEY", "EXPORT_S3_KEY_ID", "EXPORT_S3_SECRET"])
		assert.ok(secrets.includes(name), name);
});

test("no page calls Maywind open source", () => {
	// Maywind is source-available (FSL-1.1-MIT). The words may describe someone else's project, each named here.
	const allowed = ["celld , Deno's open-source runtime for Workers apps", "celld is an open-source daemon from Deno"];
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

test("FAQPage data reads links, code and emphasis in a question and its answer as plain text", () => {
	const faq = fake(
		"## About\n\n### Where is the [demo](https://demo.example) `thing`?\n\nSee the [docs](/docs/), **now**, and `config()`.\n\n- one [x](/x/)\n- two\n",
		{ path: "/faq/", faq: true },
	);
	const out = render(faq, layout, nav, facts);
	const json = out.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? "";
	const data: { mainEntity: { name: string; acceptedAnswer: { text: string } }[] } = JSON.parse(json);
	assert.deepEqual(
		data.mainEntity.map((q) => [q.name, q.acceptedAnswer.text]),
		[["Where is the demo thing?", "See the docs, now, and config(). one x; two"]],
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

// --- Docs generated from the code: they follow the catalogue, the route table, the wire format and the SDK READMEs

/** A heading's part of a page: from the element with this id up to the next heading as high or higher. */
const part = (h: string, id: string) => {
	const at = h.indexOf(` id="${id}"`);
	if (at < 0) return "";
	const level = Number(h[h.lastIndexOf("<h", at) + 2]);
	const end = h.slice(at).search(new RegExp(`<h[1-${level}][ >]`));
	return end < 0 ? h.slice(at) : h.slice(at, at + end);
};
/** Each heading's text (without its # link) and the part of the page under it. */
const headed = (h: string) =>
	new Map(
		Array.from(h.matchAll(/<h[2-4] id="([^"]+)">([\s\S]*?)<\/h[2-4]>/g), (m) => [
			text(m[2].replace(/<a class="anchor"[\s\S]*?<\/a>/, "")).trim(),
			part(h, m[1]),
		]),
	);

test("every catalogue metric has an entry in docs/metrics", () => {
	const h = pages.get("/docs/metrics/") ?? "";
	for (const m of METRICS) {
		const entry = part(h, m.id);
		assert.ok(entry, `${m.id} has an entry, at /docs/metrics/#${m.id}`);
		const t = text(entry);
		assert.ok(t.includes(m.title), `${m.id}: its title`);
		assert.ok(t.includes(m.about.slice(0, 40)), `${m.id}: what it is`);
		assert.ok(t.includes(m.unit), `${m.id}: its unit`);
		for (const d of m.dims ?? []) assert.ok(t.includes(d), `${m.id}: breaks down by ${d}`);
		if (m.good) assert.ok(t.includes(m.good === "up" ? "Higher is better" : "Lower is better"), `${m.id}: good`);
		assert.match(entry, /get_metric/, `${m.id}: its MCP tool`);
	}
	for (const g of GROUPS) assert.ok(headed(h).has(g), `a section for ${g}`);
	// A metric added to the catalogue is in the next build, with no hand edit.
	const added = metricsPage([...METRICS, { ...METRICS[0], id: "brand_new", title: "A brand new metric" }]);
	assert.match(added.body, /### A brand new metric \{#brand_new\}/);
});

test("every route is in docs/api with its role", () => {
	const h = pages.get("/docs/api/") ?? "";
	const entries = headed(h);
	for (const r of ROUTES) {
		const name = `${r.method} /api${r.path.replace(/:(\w+)/g, "{$1}")}`;
		const entry = entries.get(name);
		assert.ok(entry, `${name} is documented`);
		assert.ok(text(entry).includes(r.summary.slice(0, 40)), `${name}: its summary`);
		assert.match(entry, new RegExp(`Role: <code>${r.need}</code>`), `${name}: needs ${r.need}`);
		assert.match(entry, /<code class="language-sh">curl /, `${name}: a curl example`);
		if (r.need !== "public") assert.match(entry, /Authorization: Bearer \$MAYWIND_TOKEN/, `${name}: with a token`);
		for (const q of Object.keys(r.query ?? {})) assert.ok(text(entry).includes(q), `${name}: parameter ${q}`);
	}
});

test("docs/api says which routes refuse API tokens and which need access to every game, as the code decides", () => {
	const entries = headed(pages.get("/docs/api/") ?? "");
	for (const r of ROUTES) {
		const name = `${r.method} /api${r.path.replace(/:(\w+)/g, "{$1}")}`;
		const role = text(entries.get(name) ?? "").match(/Role: [^.]*\./)?.[0] ?? "";
		assert.ok(role, `${name}: says who may call it`);
		const refused = role.includes("members and the admin token only; API tokens are refused");
		assert.equal(refused, refusesTokens(r), `${name}: ${role}`);
		if (refused) assert.doesNotMatch(role, /token needs write access/, `${name}: no token may call it`);
		assert.equal(role.includes("with access to every game"), needsEveryGame(r), `${name}: ${role}`);
	}
	assert.ok(ROUTES.some(refusesTokens) && ROUTES.some(needsEveryGame), "both rules apply somewhere");
});

test("the events reference follows sdk/wire.ts: types, statuses, limits and every refusal", () => {
	const t = text(pages.get("/docs/events/") ?? "");
	for (const type of EVENT_TYPES) assert.ok(t.includes(type), type);
	for (const s of Object.values(STATUS).flat()) assert.ok(t.includes(s), s);
	for (const n of [MAX_EVENTS, MAX_FIELDS, MAX_FIELD_TEXT, MAX_MESSAGE, MAX_DETAIL, MAX_QUEUE])
		assert.ok(t.includes(String(n)), `the limit ${n}`);
	const contract: { problem: { event: Record<string, unknown> }[] } = JSON.parse(
		readFileSync("sdk/contract.json", "utf8"),
	);
	const reasons = new Set(contract.problem.map((c) => problem(c.event)).filter((r) => r !== null));
	assert.ok(reasons.size >= 10);
	for (const r of reasons) assert.ok(t.includes(r), `the refusal "${r}" is explained`);
});

test("each SDK's README is a docs page, with its links pointing at the docs or the repository", () => {
	for (const [name, file] of [
		["ts", "sdk/README.md"],
		["rust", "sdk/rust/README.md"],
		["swift", "sdk/swift/README.md"],
		["godot", "sdk/godot/addons/maywind/README.md"],
		["cpp", "sdk/cpp/README.md"],
	]) {
		const h = pages.get(`/docs/sdks/${name}/`);
		assert.ok(h, `/docs/sdks/${name}/`);
		const md = readFileSync(file, "utf8");
		for (const [, heading] of md.matchAll(/^#{2,3} (.+)$/gm))
			assert.ok(headed(h).has(heading.replace(/`/g, "")), `${name}: ${heading}`);
		assert.doesNotMatch(h, /href="[^":#]*README\.md/, `${name}: no link to a README file`);
	}
	assert.match(pages.get("/docs/sdks/") ?? "", /href="\/docs\/sdks\/rust\/"/, "the SDKs' index lists them");
});

test("the changelog page is CHANGELOG.md, grouped by day, newest first", () => {
	const md = readFileSync("CHANGELOG.md", "utf8");
	const days = [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
	assert.ok(days.length >= 1 && days.every((d) => /^\d{1,2} [A-Z][a-z]+ \d{4}$/.test(d)), "headed by day");
	const time = days.map((d) => Date.parse(`${d} UTC`));
	assert.ok(
		time.every((t, i) => !Number.isNaN(t) && (i === 0 || t < time[i - 1])),
		"each day once, newest first",
	);
	const h = pages.get("/changelog/") ?? "";
	for (const d of days) assert.ok(headed(h).has(d), d);
	assert.doesNotMatch(h, /kept by hand|under its month/, "no contributors' rules on the page");
	assert.match(readFileSync("AGENTS.md", "utf8"), /CHANGELOG\.md/, "the rule to keep it by hand");
});

test("the changelog page opens with where it comes from and how to follow it", () => {
	const h = pages.get("/changelog/") ?? "";
	assert.match(
		h,
		/href="https:\/\/github\.com\/krzysztofradomski\/maywind\/blob\/main\/CHANGELOG\.md"/,
		"the source file",
	);
	assert.match(h, /href="\/changelog\.md"/, "the Markdown copy");
});

test("the company, support and trust pages are written, linked from the footer, and say no certification is held", () => {
	const footer = (pages.get("/") ?? "").match(/<footer[\s\S]*<\/footer>/)?.[0] ?? "";
	for (const href of [
		"/about/",
		"/press/",
		"/contact/",
		"/support/",
		"/security/",
		"/trust/subprocessors/",
		"/trust/certifications/",
		"/legal/dpa/",
		"/sitemap.xml",
	])
		assert.ok(footer.includes(`href="${href}"`), `the footer links ${href}`);
	for (const path of ["/pricing/", "/integrations/", "/security/", "/trust/certifications/", "/faq/", "/support/"])
		assert.ok(pages.has(path), `${path} is built`);
	assert.match(pages.get("/trust/certifications/") ?? "", /holds no certification/);
});

test("trust pages say what the code does, and the comparison cites GameAnalytics' trust page for its certifications", () => {
	const gdpr = text(pages.get("/trust/gdpr/") ?? "");
	assert.match(gdpr, /no lookup by install/, "access means paging through a game's events");
	assert.match(gdpr, /at most 92 days a request/);
	// The audit table holds the actor, the action, the time and the game (src/audit.ts), and no address.
	assert.match(text(pages.get("/security/") ?? ""), /who, what, when and which game/);
	const certs = (pages.get("/compare/") ?? "").match(/<tr>\s*<td>Certifications<\/td>[\s\S]*?<\/tr>/)?.[0] ?? "";
	assert.match(certs, /href="https:\/\/gameanalytics\.com\/trust"/);
});

test("every legal page says Draft while the lawyer's review is not confirmed", () => {
	for (const path of ["/legal/terms/", "/legal/privacy/", "/legal/cookies/", "/legal/dpa/"]) {
		assert.match(pages.get(path) ?? "", /class="draft"[^>]*>[\s\S]*?Draft/, path);
	}
	assert.equal(facts.legal_reviewed, false, "the owner flips this after a review, and this test is then updated");
});

test("the FAQ has its questions in nine groups, as FAQPage data", () => {
	const h = pages.get("/faq/") ?? "";
	const data: { mainEntity: unknown[] } = JSON.parse(
		h.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? "{}",
	);
	assert.ok(data.mainEntity.length >= 45, `${data.mainEntity.length} questions`);
	assert.equal(h.match(/<h2 id=/g)?.length, 9, "nine groups");
});

// --- Facts and pages from the code and the repository's own docs: a change there is a change on the site

test("facts from the code are merged over facts.json, and a changed source changes the page", () => {
	const code = codeFacts();
	assert.equal(code.metric_count, METRICS.length);
	assert.equal(code.mcp_tools, TOOLS.length);
	assert.equal(code.max_events, MAX_EVENTS);
	assert.equal(code.max_fields, MAX_FIELDS);
	assert.equal(code.max_queue, MAX_QUEUE);
	const page = fake("{{fact:metric_count}} metrics, {{fact:mcp_tools}} tools: {{fact:mcp_tool_names}}.");
	const more = codeFacts(
		[...METRICS, { ...METRICS[0], id: "brand_new" }],
		[...TOOLS, { ...TOOLS[0], name: "new_tool" }],
	);
	const out = text(render(page, layout, nav, { ...facts, ...more }));
	assert.ok(out.includes(`${METRICS.length + 1} metrics, ${TOOLS.length + 1} tools`), out);
	assert.ok(out.includes("new_tool"), "the tool names follow TOOLS");
	// No page copies these numbers by hand any more.
	for (const f of walkMd("content")) {
		const md = readFileSync(f, "utf8");
		assert.doesNotMatch(md, /\beight (MCP )?tools\b|\bthere are eight\b/i, `${f}: write {{fact:mcp_tools}}`);
		assert.doesNotMatch(md, new RegExp(`\\b${METRICS.length}\\b (game )?metric`), `${f}: write {{fact:metric_count}}`);
	}
	for (const path of ["/faq/", "/press/", "/product/analytics/", "/docs/analysis/dashboards/", "/compare/firebase/"])
		assert.ok(text(pages.get(path) ?? "").includes(`${METRICS.length}`), `${path} gives the metric count`);
});

test("the MCP page's tool table is made from TOOLS", () => {
	const h = pages.get("/docs/ai/mcp/") ?? "";
	const tools = part(h, "the-tools");
	for (const t of TOOLS) {
		assert.ok(tools.includes(`<code>${t.name}</code>`), t.name);
		assert.ok(text(tools).includes(t.title), `${t.name}: ${t.title}`);
	}
	assert.match(
		mcpToolTable([...TOOLS, { ...TOOLS[0], name: "new_tool", title: "A new tool" }]),
		/`new_tool` \| A new tool/,
	);
});

test("the limits page's table of what a game may send is made from sdk/wire.ts", () => {
	const t = text(part(pages.get("/docs/self-hosting/limits/") ?? "", "what-a-game-may-send"));
	for (const n of [MAX_EVENTS, MAX_FIELDS, MAX_FIELD_TEXT, MAX_QUEUE, MAX_EXPERIMENTS])
		assert.ok(t.includes(String(n)), `the limit ${n}`);
	assert.ok(t.includes("4 MiB") && t.includes("64 KiB"), "request bodies, with and without the key");
});

test("the glossary, celld and warehouse pages are made from GLOSSARY.md, doc/celld.md and doc/data.md", () => {
	const glossary = readFileSync("GLOSSARY.md", "utf8");
	const shown = glossary.slice(0, glossary.indexOf("### How it is built"));
	const h = headed(pages.get("/docs/glossary/") ?? "");
	for (const [, term] of shown.matchAll(/^\*\*(.+)\*\*:$/gm)) assert.ok(h.has(term), `the glossary defines ${term}`);
	for (const [, group] of shown.matchAll(/^### (.+)$/gm)) assert.ok(h.has(group), `the glossary has ${group}`);
	for (const [path, file] of [
		["/docs/self-hosting/celld/", "doc/celld.md"],
		["/docs/data/warehouse/", "doc/data.md"],
	]) {
		const page = headed(pages.get(path) ?? "");
		// Headings, not shell comments inside code blocks.
		const md = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "");
		for (const [, heading] of md.matchAll(/^#{2,3} (.+)$/gm)) assert.ok(page.has(heading.replace(/`/g, "")), heading);
	}
	for (const f of ["content/docs/glossary.md", "content/docs/self-hosting/celld.md", "content/docs/data/warehouse.md"])
		assert.ok(!existsSync(f), `${f} is made from the repository's own doc now`);
	// A change to the source is a change to the page.
	for (const doc of REPO_DOCS.filter((d) => d.file !== "GLOSSARY.md")) {
		const src = readFileSync(doc.file, "utf8");
		const before = repoDoc(doc, src, String(facts.repository));
		const after = repoDoc(doc, `${src}\n\n## A section added later\n\nNew words.\n`, String(facts.repository));
		assert.doesNotMatch(before.body, /A section added later/);
		assert.match(after.body, /A section added later/, doc.file);
	}
	const g = REPO_DOCS.find((d) => d.file === "GLOSSARY.md");
	assert.ok(g);
	const changed = repoDoc(g, glossary.replace("**Install**:", "**Copy**:"), String(facts.repository));
	assert.match(changed.body, /^### Copy$/m);
});

test("the limits page counts the rows an event writes from the events indexes in the migrations", () => {
	const sql = readdirSync("migrations")
		.map((f) => readFileSync(join("migrations", f), "utf8"))
		.join("\n");
	const indexes = [...sql.matchAll(/CREATE (?:UNIQUE )?INDEX (\w+) ON events \([^)]*\)( WHERE[^;]*)?;/g)];
	const dropped = new Set([...sql.matchAll(/DROP INDEX (?:IF EXISTS )?(\w+)/g)].map((m) => m[1]));
	const live = indexes.filter((m) => !dropped.has(m[1]));
	// Every event the SDKs send is numbered (n), so the unique index on it takes an entry too; fp and fields are not
	// on every event.
	const always = live.filter((m) => !m[2] || /n IS NOT NULL/.test(m[2]));
	const t = text(pages.get("/docs/self-hosting/limits/") ?? "");
	assert.ok(t.includes(`${always.length + 1} rows`), `an event writes its row and ${always.length} index entries`);
	assert.ok(t.includes(`${always.length} index entries`), `${always.length} index entries`);
	assert.doesNotMatch(t, /two index entries/);
	for (const m of live) assert.ok(t.includes(m[1]), `names ${m[1]}`);
});

test("the pricing page shows its method and dates, and the hosted price from the facts", () => {
	const h = pages.get("/pricing/") ?? "";
	assert.match(h, /How this was measured/);
	assert.match(h, /2026-12-18/, "the day the rows were counted and Cloudflare's prices were read");
	assert.ok(h.includes(String(facts.hosted_price)), "the hosted price is the fact");
});

test("the pricing page's examples are indie-sized, and each cost follows from the page's own figures", () => {
	const md = readFileSync("content/pricing.md", "utf8");
	const n = (s: string) => Number(s.replaceAll(",", ""));
	// | **A game jam entry** or free web game | 25 | **$0** |
	const rows = [...md.matchAll(/^\| \*\*[^|]+\| ([\d,]+) +\| \*\*(?:about )?\$(\d+)\*\*/gm)];
	assert.ok(rows.length >= 4, `${rows.length} examples`);
	const figure = (re: RegExp) => n(re.exec(md)?.[1] ?? "NaN");
	const read = figure(/One check-in reads about \*\*([\d,]+) rows/);
	const written = figure(/writes about \*\*([\d,]+) rows/);
	assert.match(md, /Free plan, with one check-in a day.*Workers Paid, with five check-ins a day/s);
	for (const [, daily, cost] of rows) {
		const players = n(daily);
		assert.ok(players <= 10_000, `${daily} people a day is no indie game`);
		const reads = players * read * (cost === "0" ? 1 : 5);
		if (cost === "0") {
			assert.ok(reads <= 5e6 && players * written <= 1e5, `${daily} a day fits the Free plan`);
			continue;
		}
		const over = (used: number, included: number, price: number) => (Math.max(0, used - included) / 1e6) * price;
		const bill = 5 + over(reads * 30, 25e9, 0.001) + over(players * written * 30, 50e6, 1);
		assert.ok(
			Math.abs(bill - Number(cost)) < 2,
			`${daily} a day: $${cost} on the page, $${bill.toFixed(2)} worked out`,
		);
	}
	for (const [path, h] of pages)
		assert.doesNotMatch(text(h), /10,000 and 100,000 daily installs|10k and 100k daily installs/, path);
});

test("the comparison pages price the pricing page's games, at the pricing page's costs", () => {
	const row = (md: string, cost: RegExp) =>
		new Map([...md.matchAll(cost)].map(([, daily, dollars]) => [daily, dollars] as const));
	const ours = row(
		readFileSync("content/pricing.md", "utf8"),
		/^\| \*\*[^|]+\| ([\d,]+) +\| \*\*(?:about )?\$(\d+)\*\*/gm,
	);
	for (const them of ["gameanalytics", "firebase", "unity-analytics", "posthog"]) {
		const theirs = row(
			readFileSync(`content/compare/${them}.md`, "utf8"),
			/^\| ([\d,]+)(?: \([^)]*\))? +\|[^|]+\| (?:About )?\$(\d+)[^|]*\|$/gm,
		);
		assert.deepEqual([...theirs.keys()], ["100", "2,000", "10,000"], them);
		for (const [daily, dollars] of theirs) assert.equal(dollars, ours.get(daily), `${them}: ${daily} a day`);
	}
});

test("the press kit zip holds the logos in both themes and the screenshots", () => {
	const dir = mkdtempSync(join(tmpdir(), "maywind-press-"));
	const file = join(dir, "kit.zip");
	writeFileSync(file, readFileSync("site/press/press-kit.zip"));
	const names = execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).split("\n");
	for (const n of ["light", "dark"])
		for (const ext of ["svg", "png"]) assert.ok(names.includes(`press-kit/maywind-mark-${n}.${ext}`), `${n} ${ext}`);
	assert.ok(names.includes("shots/overview.webp"));
});

test("llms.txt links every docs page's .md copy", () => {
	const llms = readFileSync("site/llms.txt", "utf8");
	const full = readFileSync("site/llms-full.txt", "utf8");
	assert.match(llms, /^# Maywind\n\n> /, "a title and a summary, as llmstxt.org lays it out");
	// What it promises about the Markdown copies is true: the landing page has none, and this file is its summary.
	assert.ok(!existsSync("site/index.md"), "the landing page has no Markdown copy");
	assert.match(llms, /Every page of https:\/\/maywind\.app but the landing page has a Markdown copy/);
	assert.doesNotMatch(pages.get("/") ?? "", /type="text\/markdown"/, "and does not point to one");
	const docs = [...pages.keys()].filter((p) => p.startsWith("/docs/"));
	assert.ok(docs.length >= 8);
	for (const path of docs) {
		const md = `${path.slice(0, -1)}.md`;
		assert.ok(llms.includes(`](https://maywind.app${md}): `), `${md} is listed with a summary`);
		const copy = readFileSync(`site${md}`, "utf8");
		assert.match(copy, /^# .+\n\n> .+/, `${md} starts with its title and description`);
		assert.match(pages.get(path) ?? "", new RegExp(`<link rel="alternate" type="text/markdown" href="${md}">`));
		assert.ok(full.includes(copy.trim()), `${md} is in llms-full.txt`);
	}
	for (const m of METRICS.slice(0, 5)) assert.ok(full.includes(m.title), "the generated docs are in it");
});

test("the sitemap lists every built page, and every page may be indexed under a title of its own", () => {
	const sitemap = readFileSync("site/sitemap.xml", "utf8");
	const locs = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1]).sort();
	assert.deepEqual(locs, [...pages.keys()].map((p) => `https://maywind.app${p}`).sort());
	const titles = new Map<string, string>();
	for (const [path, h] of pages) {
		assert.doesNotMatch(h, /<meta name="robots"/, `${path} may be indexed`);
		assert.ok(
			h.includes(`<link rel="canonical" href="https://maywind.app${path}">`),
			`${path} is its own main address`,
		);
		const title = h.match(/<title>(.*?)<\/title>/)?.[1] ?? "";
		assert.equal(titles.get(title), undefined, `${path} shares its title, ${title}`);
		titles.set(title, path);
	}
	assert.match(readFileSync("site/robots.txt", "utf8"), /^Sitemap: https:\/\/maywind\.app\/sitemap\.xml$/m);
});

test("search-index.json has every page, and security.txt names the contact and expires in a year", () => {
	const index: { path: string; title: string; section: string; text: string }[] = JSON.parse(
		readFileSync("site/search-index.json", "utf8"),
	);
	assert.deepEqual(index.map((e) => e.path).sort(), [...pages.keys()].filter((p) => p !== "/").sort());
	for (const e of index) assert.ok(e.title && e.text.length > 20, e.path);
	assert.ok(index.find((e) => e.path === "/docs/metrics/")?.text.includes(METRICS[0].title));

	const security = readFileSync("site/.well-known/security.txt", "utf8");
	assert.ok(security.split("\n").includes(`Contact: ${String(facts.contact_security)}`), "the security contact");
	assert.match(String(facts.contact_security), /^https:\/\/github\.com\/.+\/security\/advisories\/new$/);
	const expires = Date.parse(security.match(/^Expires: (.+)$/m)?.[1] ?? "");
	const days = (expires - Date.now()) / 86_400_000;
	assert.ok(days > 360 && days <= 366, `expires in ${days} days`);
	assert.match(security, /^Canonical: https:\/\/maywind\.app\/\.well-known\/security\.txt$/m);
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
	assert.ok(links.includes("/docs/self-hosting/celld/"), "links the site's celld docs");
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

test("the page's kind, a class on body, gets none of the content box's spacing, so the header sits at the top", () => {
	const css = readFileSync("site/site.css", "utf8");
	for (const kind of ["docs", "page"]) assert.doesNotMatch(css, new RegExp(`(^|,)\\s*\\.${kind}\\s*[,{]`, "m"), kind);
});

test("the ASVS page lists all 70 Level 1 requirements, and its totals match the list", () => {
	const page = readFileSync("content/trust/asvs.md", "utf8");
	const results = [...page.matchAll(/^\| (\d+\.\d+\.\d+) +\|[^|]+\| ([^|]+?) +\|/gm)].map((m) => ({
		id: m[1],
		result: m[2],
	}));
	assert.equal(new Set(results.map((r) => r.id)).size, 70);
	for (const result of ["Met", "Partly", "Not met", "Doesn't apply"]) {
		const total = Number(new RegExp(`^\\| ${result} +\\| (\\d+) +\\|`, "m").exec(page)?.[1]);
		assert.equal(results.filter((r) => r.result === result).length, total, result);
	}
});

test("pages, scripts, styles and text files name UTF-8 in their header, on the site and the admin", () => {
	const types: Record<string, string> = {
		"/": "text/html",
		"/*/": "text/html",
		"/*.js": "text/javascript",
		"/*.css": "text/css",
		"/*.txt": "text/plain",
		"/*.md": "text/markdown",
		"/*.xml": "application/xml",
	};
	for (const file of ["site/_headers", "public/_headers"]) {
		const rules = readFileSync(file, "utf8");
		for (const [path, type] of Object.entries(types))
			assert.ok(rules.includes(`\n${path}\n  Content-Type: ${type}; charset=utf-8\n`), `${file} ${path}`);
	}
});

test("the showcase shows each game with a picture, a way to play it and what it measures, and takes submissions by email", () => {
	const page = pages.get("/showcase/") ?? "";
	const names = ["The Lava Ladle", "The Last Greenhouse", "Starfighters of Leuchars", "Outpost Luna"];
	const stories = page.split("<h2").slice(1, names.length + 1);
	for (const [i, name] of names.entries()) {
		const story = stories[i] ?? "";
		assert.ok(text(story).includes(name), name);
		const [, src = "", alt = ""] = story.match(/<img src="([^"]+)" alt="([^"]+)"/) ?? [];
		assert.ok(existsSync(`site${src}`) && alt.length > 20, `${name}: a described picture`);
		assert.match(story, /<a class="btn" href="https:/, `${name}: a link to play`);
		assert.match(text(story), /\bI (also )?(track|see)\b|\bIt sends\b/, `${name}: how the analytics is used`);
	}
	assert.match(page, /<a class="btn primary" href="mailto:hello@maywind\.app\?subject=/, "a button to submit a game");
});

test("the story and the about page link to each other, and the menus lead to the story and the showcase", () => {
	assert.match(pages.get("/about/") ?? "", /<main[\s\S]*href="\/story\/"[\s\S]*<\/main>/);
	assert.match(pages.get("/story/") ?? "", /<main[\s\S]*href="\/about\/"[\s\S]*<\/main>/);
	assert.match(html, /<header[\s\S]*href="\/showcase\/"[\s\S]*<\/header>/);
	for (const path of ["/story/", "/showcase/"])
		assert.match(html, new RegExp(`<footer[\\s\\S]*href="${path}"[\\s\\S]*</footer>`), path);
});

test("opening the folded menu leaves the bar where it is", () => {
	const css = readFileSync("site/site.css", "utf8");
	const narrow = css.slice(css.indexOf("@media (max-width: 900px)"));
	// Centred in a minimum height, the bar's row moves up as soon as the open menu makes the header taller than that.
	const wrap = /\.site-header \.wrap\s*\{([^}]*)\}/.exec(narrow)?.[1] ?? "";
	assert.match(wrap, /min-height: 0;/);
	assert.match(wrap, /padding-block: 17px;/, "17 + a 38px button + 17 is the 72px bar of wide screens");
});

test("the landing page's opening names every SDK and links to it, and gives the size to the web one only", () => {
	const hero = html.slice(html.indexOf('<div class="hero">'), html.indexOf('<section id="see">'));
	const sdks = [...pages.keys()].filter((p) => /^\/docs\/sdks\/[^/]+\/$/.test(p));
	assert.ok(sdks.length >= 5, "the docs have a page for each SDK");
	for (const path of sdks) assert.ok(hero.includes(`href="${path}"`), `${path} is linked from the opening`);
	assert.match(hero, /JavaScript and TypeScript<\/a>\s*\(8&nbsp;KB\)/);
});

test("Unreal is never listed without saying that it hasn't been tested, and Unity isn't listed", () => {
	const hero = html.slice(html.indexOf('<div class="hero">'), html.indexOf('<section id="see">'));
	assert.match(hero, /Unreal\*/);
	assert.match(hero, /\* Unreal [^<]*hasn't been tested/);
	assert.doesNotMatch(hero, /Unity/, "it has no C# binding and no dynamic library to load");
	const choosing = pages.get("/docs/choosing-an-sdk/") ?? "";
	assert.match(choosing, /Unreal\*/);
	assert.match(choosing, /Unreal can link the C\+\+ library[^<]*been\s+tested yet/);
});

test("each game in the showcase has its technology, platforms and unique events in a table under its picture", () => {
	const page = pages.get("/showcase/") ?? "";
	const games = page.split("<h2").filter((part) => part.includes('<img src="/games/'));
	assert.equal(games.length, 4);
	for (const game of games) {
		const heads = [...game.matchAll(/<th>([^<]+)<\/th>/g)].map((m) => m[1]);
		assert.deepEqual(heads, ["Made with", "Plays on", "Unique events"]);
		assert.match(game, /<img [^>]+><\/p>\s*<div class="table">/, "right under the picture");
		assert.match(
			game,
			/<td>\d+, such as <code>[\w:-]+( (start|complete|fail))?<\/code><\/td>\s*<\/tr>/,
			"how many, and one by its literal name",
		);
	}
});
