// The website at maywind.app: Markdown pages in content/ rendered into site/ with one shared layout
// (content/_layout.html), which a static-assets Worker serves (wrangler.site.jsonc). scripts/build.ts runs it.
//
// A page is content/<path>.md (or content/<path>/index.md) with a front-matter block between --- lines. Facts only the
// owner knows live in content/facts.json and are written as {{fact:name}}; one that is missing or empty fails the
// build, so nothing ships with a placeholder. The landing page (content/index.html) keeps its hand-written body and
// gets the shared header and footer in its <!--#header--> and <!--#footer--> slots.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { crc32 } from "node:zlib";
import { Marked, type MarkedToken, Parser, TextRenderer, type Token } from "marked";

export const ORIGIN = "https://maywind.app";
const CONTENT = "content";
const OUT = "site";
/** What the last build wrote into site/, so the next one removes it first and a moved page leaves nothing behind. */
const MANIFEST = `${OUT}/.built`;
const DEPLOY = "https://deploy.workers.cloudflare.com/?url=https://github.com/krzysztofradomski/maywind";

export type Page = {
	path: string;
	title: string;
	description: string;
	section: string;
	order?: number;
	body: string;
	/** Needs a lawyer's review: says "Draft" until facts.legal_reviewed is true. Every page under /legal/ is one. */
	draft?: boolean;
	/** Comparison pages: the day the claims about the other product were checked (YYYY-MM-DD), and where. */
	checked?: string;
	sources?: string[];
	/** The page is questions and answers (### Question, then the answer), also given to search engines as FAQPage. */
	faq?: boolean;
	/** A zip the build makes next to the page from these files and folders (the press kit). */
	zip?: string;
	files?: string[];
};

const KEYS = new Set([
	"title",
	"description",
	"section",
	"order",
	"draft",
	"checked",
	"sources",
	"faq",
	"zip",
	"files",
]);
const LISTS = new Set(["sources", "files"]);

/** The address a file in content/ is served at: docs/index.md is /docs/, faq.md is /faq/. */
const pathOf = (file: string, root: string) => {
	const rel = relative(root, file)
		.replace(/\.md$/, "")
		.replace(/(^|\/)index$/, "");
	return rel ? `/${rel}/` : "/";
};
const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, "$1");

/** Reads a page: front matter between --- lines (key: value, and a list as a key alone followed by "- x" lines). */
export function readPage(file: string, root = CONTENT): Page {
	const src = readFileSync(file, "utf8");
	const head = src.match(/^---\n([\s\S]*?)\n---\n?/);
	if (!head) throw new Error(`${file}: a page starts with front matter between --- lines`);
	const meta: Record<string, string | string[]> = {};
	let list: string[] | null = null;
	for (const line of head[1].split("\n")) {
		if (!line.trim()) continue;
		const item = line.match(/^\s*-\s+(.*)$/);
		if (item) {
			if (!list) throw new Error(`${file}: "${line}" is a list item under no list`);
			list.push(unquote(item[1]));
			continue;
		}
		const pair = line.match(/^([a-z_]+):\s*(.*)$/);
		if (!pair) throw new Error(`${file}: can't read the front matter line "${line}"`);
		const [, key, value] = pair;
		if (!KEYS.has(key)) throw new Error(`${file}: unknown front matter key "${key}"`);
		if (LISTS.has(key)) meta[key] = list = [];
		else {
			meta[key] = unquote(value);
			list = null;
		}
	}
	const text = (key: string) => {
		const v = meta[key];
		return typeof v === "string" ? v : undefined;
	};
	const title = text("title"),
		description = text("description");
	if (!title || !description) throw new Error(`${file}: a page needs a title and a description`);
	const page: Page = {
		path: pathOf(file, root),
		title,
		description,
		section: text("section") ?? "",
		body: src.slice(head[0].length),
	};
	const order = text("order");
	if (order !== undefined) {
		if (!/^-?\d+$/.test(order)) throw new Error(`${file}: order is a whole number`);
		page.order = Number(order);
	}
	for (const flag of ["draft", "faq"] as const) if (text(flag) === "true") page[flag] = true;
	const checked = text("checked"),
		zip = text("zip");
	if (checked !== undefined) page.checked = checked;
	if (zip !== undefined) page.zip = zip;
	for (const key of ["sources", "files"] as const) {
		const v = meta[key];
		if (Array.isArray(v)) page[key] = v;
	}
	return page;
}

// --- Navigation

type Link = { label: string; href: string };
type Menu = { label: string; href?: string; items?: Link[] };
export type Nav = { header: Menu[]; footer: { label: string; links: Link[] }[]; pages: Page[] };

/** The public demo's address, set once in the hosted environment of wrangler.jsonc. */
const demo = () => {
	const host = readFileSync("wrangler.jsonc", "utf8").match(/"DEMO_HOST":\s*"([a-z0-9.-]+)"/)?.[1];
	if (!host) throw new Error("site: wrangler.jsonc names no DEMO_HOST for the Live demo link");
	return `https://${host}`;
};

const PRODUCT: Link[] = [
	{ label: "Analytics", href: "/product/analytics/" },
	{ label: "Live ops", href: "/product/live-ops/" },
	{ label: "AI agent and MCP", href: "/product/ai/" },
	{ label: "Data and API", href: "/product/data/" },
	{ label: "Self-hosting", href: "/product/self-hosting/" },
];

/** The site's map. A page that doesn't exist yet is left out, never shown as "coming soon". */
export function navigation(pages: Page[]): Nav {
	const have = new Set(["/", ...pages.map((p) => p.path)]);
	const exists = (href: string) => !href.startsWith("/") || have.has(href.split("#")[0]);
	const keep = (links: Link[]) => links.filter((l) => exists(l.href));
	const header: Menu[] = [
		{ label: "Product", href: "/product/", items: PRODUCT },
		{
			label: "Solutions",
			href: "/solutions/",
			items: [
				{ label: "Web and itch.io", href: "/solutions/web/" },
				{ label: "Mobile", href: "/solutions/mobile/" },
				{ label: "PC and Steam", href: "/solutions/pc-steam/" },
				{ label: "Native engines", href: "/solutions/native/" },
			],
		},
		{ label: "Docs", href: "/docs/" },
		{ label: "Pricing", href: "/pricing/" },
		{
			label: "Resources",
			items: [
				{ label: "Guides", href: "/guides/" },
				{ label: "Compare", href: "/compare/" },
				{ label: "Changelog", href: "/changelog/" },
				{ label: "FAQ", href: "/faq/" },
			],
		},
		{ label: "Live demo", href: demo() },
	]
		.map((m) => ({ ...m, href: m.href && exists(m.href) ? m.href : undefined, items: m.items && keep(m.items) }))
		.filter((m) => m.href || m.items?.length);
	const footer = [
		{
			label: "Product",
			links: [...PRODUCT, { label: "Integrations", href: "/integrations/" }, { label: "Pricing", href: "/pricing/" }],
		},
		{
			label: "Learn",
			links: [
				{ label: "Docs", href: "/docs/" },
				{ label: "Guides", href: "/guides/" },
				{ label: "FAQ", href: "/faq/" },
				{ label: "Changelog", href: "/changelog/" },
			],
		},
		{
			label: "Company",
			links: [
				{ label: "About", href: "/about/" },
				{ label: "Press", href: "/press/" },
				{ label: "Contact", href: "/contact/" },
			],
		},
		{
			label: "Support",
			links: [
				{ label: "Support", href: "/support/" },
				// The self-hosting docs' status page section, until a hosted status page is live (ruling R8-7).
				{ label: "Status", href: "/docs/self-hosting/#status-page" },
				{ label: "Security", href: "/security/" },
			],
		},
		{
			label: "Legal",
			links: [
				{ label: "Terms", href: "/legal/terms/" },
				{ label: "Privacy", href: "/legal/privacy/" },
				{ label: "Cookies", href: "/legal/cookies/" },
				{ label: "DPA", href: "/legal/dpa/" },
				{ label: "Sub-processors", href: "/trust/subprocessors/" },
				{ label: "Trust", href: "/trust/" },
			],
		},
	]
		.map((c) => ({ ...c, links: keep(c.links) }))
		.filter((c) => c.links.length);
	return { header, footer, pages };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const link = (l: Link, current: string, cls = "") =>
	`<a${cls ? ` class="${cls}"` : ""} href="${esc(l.href)}"${l.href === current ? ' aria-current="page"' : ""}>${esc(l.label)}</a>`;

function headerNav(nav: Nav, current: string): string {
	const items = nav.header.map((m) => {
		if (!m.items?.length) return `<li>${link({ label: m.label, href: m.href ?? "/" }, current)}</li>`;
		const top = m.href
			? link({ label: m.label, href: m.href }, current)
			: `<button type="button" aria-expanded="false">${esc(m.label)}</button>`;
		return `<li class="menu">${top}<ul>${m.items.map((i) => `<li>${link(i, current)}</li>`).join("")}</ul></li>`;
	});
	items.push(`<li class="deploy">${link({ label: "Deploy", href: DEPLOY }, current, "btn small primary")}</li>`);
	return `<ul>${items.join("")}</ul>`;
}

const footerNav = (nav: Nav, current: string) =>
	nav.footer
		.map(
			(c) =>
				`<div><p class="group">${esc(c.label)}</p><ul>${c.links.map((l) => `<li>${link(l, current)}</li>`).join("")}</ul></div>`,
		)
		.join("");

/** The docs sections in reading order; a section not named here comes after them. */
const DOCS_SECTIONS = [
	"Getting started",
	"SDKs",
	"Events",
	"Analysis",
	"Live ops",
	"Notifications",
	"AI",
	"Data",
	"Self-hosting",
	"REST API",
];
const byOrder = (a: Page, b: Page) =>
	(a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title) || a.path.localeCompare(b.path);

function sidebar(nav: Nav, current: string): string {
	const docs = nav.pages.filter((p) => p.path.startsWith("/docs/"));
	const rank = (s: string) => (DOCS_SECTIONS.includes(s) ? DOCS_SECTIONS.indexOf(s) : DOCS_SECTIONS.length);
	const sections = [...new Set(docs.map((p) => p.section))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
	const groups = sections.map((s) => {
		const links = docs
			.filter((p) => p.section === s)
			.sort(byOrder)
			.map((p) => `<li>${link({ label: p.title, href: p.path }, current)}</li>`);
		return `<p class="group">${esc(s || "Docs")}</p><ul>${links.join("")}</ul>`;
	});
	return `<aside class="docs-side">
<form class="docs-search" role="search" hidden><label class="sr" for="docs-q">Search the docs</label><input id="docs-q" type="search" placeholder="Search the docs" autocomplete="off"><ol class="results"></ol></form>
<details class="docs-toc"><summary>Docs pages</summary><nav aria-label="Docs">${groups.join("")}</nav></details>
</aside>`;
}

/** The pages one level below this one, for a section's index page ({{pages}} in its body). */
const children = (page: Page, pages: Page[]) =>
	pages
		.filter((p) => p.path !== page.path && p.path.startsWith(page.path))
		.filter((p) => !p.path.slice(page.path.length, -1).includes("/"))
		.sort(byOrder)
		.map((p) => `- [${p.title}](${p.path}): ${p.description}`)
		.join("\n");

// --- Rendering

const slug = (s: string) =>
	s
		.toLowerCase()
		.replace(/<[^>]+>|&[a-z]+;|&#\d+;/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "") || "section";

/** Markdown to HTML: every heading gets an id and a link to itself, and a table scrolls sideways on a small screen. */
export function markdown(src: string): string {
	const seen = new Map<string, number>();
	const md = new Marked({ gfm: true, async: false });
	md.use({
		renderer: {
			heading({ tokens, depth, text }) {
				const base = slug(text);
				const n = seen.get(base) ?? 0;
				seen.set(base, n + 1);
				const id = n ? `${base}-${n}` : base;
				const inner = this.parser.parseInline(tokens);
				return `<h${depth} id="${id}">${inner} <a class="anchor" href="#${id}" aria-hidden="true" tabindex="-1">#</a></h${depth}>\n`;
			},
		},
	});
	return md
		.parse(src, { async: false })
		.replace(/<table>/g, '<div class="table"><table>')
		.replace(/<\/table>/g, "</table></div>");
}

/** Whether a token is of this type. marked types a token as one of its own or a generic one (an extension's), so
 *  its type field alone doesn't narrow it. */
const is = <T extends MarkedToken["type"]>(t: Token, type: T): t is Extract<MarkedToken, { type: T }> =>
	t.type === type;

/** Plain text of Markdown tokens, for search engines' data and the search index. */
const plain = (tokens: Token[]) => new Parser().parseInline(tokens, new TextRenderer());

/** FAQPage data from ### questions and the answers under them. */
function faqData(body: string): string {
	const questions: { name: string; answer: string[] }[] = [];
	let at: { name: string; answer: string[] } | null = null;
	for (const token of new Marked().lexer(body)) {
		if (is(token, "heading")) {
			at = token.depth === 3 ? { name: plain(token.tokens), answer: [] } : null;
			if (at) questions.push(at);
		} else if (at && is(token, "paragraph")) at.answer.push(plain(token.tokens));
		else if (at && is(token, "list")) at.answer.push(token.items.map((i) => i.text).join("; "));
	}
	const data = {
		"@context": "https://schema.org",
		"@type": "FAQPage",
		mainEntity: questions.map((q) => ({
			"@type": "Question",
			name: q.name,
			acceptedAnswer: { "@type": "Answer", text: q.answer.join(" ") },
		})),
	};
	// "<" never appears as itself, so no answer can close the script element.
	return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
}

/** Writes in the owner's facts. One that is unknown or empty throws, naming it. */
function withFacts(s: string, facts: Record<string, unknown>, where: string): string {
	const out = s.replace(/\{\{fact:([\w-]+)\}\}/g, (_, name: string) => {
		const v = facts[name];
		const text = typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "";
		if (!text.trim()) throw new Error(`${where}: {{fact:${name}}} is not in content/facts.json, or is empty`);
		return text;
	});
	const left = out.match(/\{\{\s*facts?\b[^}]*\}\}/);
	if (left) throw new Error(`${where}: ${left[0]} is not a fact; write {{fact:name}}`);
	return out;
}

/** The layout with its {{slots}} filled in one pass, so text inside a slot is never read as another slot. */
function fill(layout: string, slots: Record<string, string>): string {
	return layout.replace(/\{\{(\w+)\}\}/g, (all, name: string) => {
		if (!(name in slots)) throw new Error(`content/_layout.html: unknown slot ${all}`);
		return slots[name];
	});
}

function check(page: Page) {
	if (page.path.startsWith("/compare/") && page.path !== "/compare/") {
		if (!page.checked || !/^\d{4}-\d{2}-\d{2}$/.test(page.checked))
			throw new Error(`${page.path}: a comparison page needs checked: YYYY-MM-DD, the day its claims were checked`);
		if (!page.sources?.length || !page.sources.every((s) => s.startsWith("https://")))
			throw new Error(`${page.path}: a comparison page needs sources: the other product's own pages (https)`);
	}
}

export function render(page: Page, layout: string, nav: Nav, facts: Record<string, unknown>): string {
	check(page);
	const title = withFacts(page.title, facts, page.path);
	const description = withFacts(page.description, facts, page.path);
	if (description.length > 160)
		throw new Error(`${page.path}: the description is ${description.length} characters; keep it to 160`);
	const body = withFacts(page.body, facts, page.path).replace("{{pages}}", () => children(page, nav.pages));
	const draft = (page.draft || page.path.startsWith("/legal/")) && facts.legal_reviewed !== true;
	const top = [
		page.section ? `<p class="eyebrow">${esc(page.section)}</p>` : "",
		draft
			? '<p class="draft" role="note"><strong>Draft.</strong> A lawyer has not reviewed this page yet, so it may change.</p>'
			: "",
	].join("");
	const sources =
		page.checked && page.sources
			? `<aside class="sources"><p>Checked on ${esc(page.checked)}, against each product's own pages:</p><ul>${page.sources.map((s) => `<li><a href="${esc(s)}">${esc(s)}</a></li>`).join("")}</ul></aside>`
			: "";
	const docs = page.path.startsWith("/docs/");
	return withFacts(
		fill(layout, {
			title: esc(page.path === "/" ? title : `${title} · Maywind`),
			og_title: esc(title),
			description: esc(description),
			url: `${ORIGIN}${page.path}`,
			head: page.faq ? faqData(page.body) : "",
			kind: docs ? "docs" : "page",
			nav: headerNav(nav, page.path),
			sidebar: docs ? sidebar(nav, page.path) : "",
			top,
			h1: esc(title),
			body: `${markdown(body)}${sources}`,
			footer: footerNav(nav, page.path),
		}),
		facts,
		"content/_layout.html",
	);
}

/** The landing page: its own body, with the shared header and footer in its slots. */
function landing(source: string, layout: string, nav: Nav, facts: Record<string, unknown>): string {
	const chrome = render({ path: "/", title: "x", description: "x", section: "", body: "" }, layout, nav, facts);
	let out = withFacts(source, facts, "content/index.html");
	for (const tag of ["header", "footer"]) {
		const part = chrome.match(new RegExp(`<${tag} class="site-${tag}"[\\s\\S]*?</${tag}>`))?.[0];
		if (!part) throw new Error(`content/_layout.html: no <${tag} class="site-${tag}">`);
		if (!out.includes(`<!--#${tag}-->`)) throw new Error(`content/index.html: no <!--#${tag}--> slot`);
		out = out.replace(`<!--#${tag}-->`, () => part);
	}
	return out;
}

// --- Checking

const isPage = (path: string) => path.endsWith("/") || path.endsWith(".html");

/** Internal links and files that lead nowhere: an href or src to a missing page or file, or to a missing #anchor.
 *  `pages` maps each address to its HTML (any other file the site serves maps to its text, or ""). */
export function checkLinks(pages: Map<string, string>): string[] {
	const ids = new Map<string, Set<string>>();
	for (const [path, html] of pages)
		if (isPage(path)) ids.set(path, new Set(Array.from(html.matchAll(/\sid="([^"]+)"/g), (m) => m[1])));
	const broken: string[] = [];
	for (const [path, html] of pages) {
		if (!isPage(path)) continue;
		for (const [, raw] of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
			// Another origin, mailto:, data: and the like are not this site's to check.
			if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//")) continue;
			const url = new URL(raw.replace(/&amp;/g, "&"), `https://site.invalid${path}`);
			let target = decodeURIComponent(url.pathname).replace(/\/index\.html$/, "/");
			if (!pages.has(target) && pages.has(`${target}/`)) target += "/";
			const anchor = decodeURIComponent(url.hash.slice(1));
			if (!pages.has(target) || (anchor && !ids.get(target)?.has(anchor))) broken.push(`${path} → ${raw}`);
		}
	}
	return [...new Set(broken)];
}

// --- Zip, for the press kit

/** A zip of the files as they are (stored, not compressed: images are compressed already). */
export function zip(files: { name: string; data: Uint8Array }[]): Buffer {
	const parts: Buffer[] = [];
	const central: Buffer[] = [];
	let offset = 0;
	const DATE = (1 << 5) | 1; // 1980-01-01, so the same files make the same zip
	for (const f of files) {
		const name = Buffer.from(f.name, "utf8");
		const crc = crc32(f.data);
		const size = f.data.byteLength;
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4); // version needed: 2.0
		local.writeUInt16LE(0x0800, 6); // names are UTF-8
		local.writeUInt16LE(DATE, 12);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(size, 18);
		local.writeUInt32LE(size, 22);
		local.writeUInt16LE(name.length, 26);
		parts.push(local, name, Buffer.from(f.data));
		const entry = Buffer.alloc(46);
		entry.writeUInt32LE(0x02014b50, 0);
		entry.writeUInt16LE(20, 4);
		entry.writeUInt16LE(20, 6);
		entry.writeUInt16LE(0x0800, 8);
		entry.writeUInt16LE(DATE, 14);
		entry.writeUInt32LE(crc, 16);
		entry.writeUInt32LE(size, 20);
		entry.writeUInt32LE(size, 24);
		entry.writeUInt16LE(name.length, 28);
		entry.writeUInt32LE(offset, 42);
		central.push(entry, name);
		offset += 30 + name.length + size;
	}
	const directory = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(files.length, 8);
	end.writeUInt16LE(files.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...parts, directory, end]);
}

/** A page's zip: each file by its name, each folder's files under the folder's name. */
function zipFor(page: Page): Buffer {
	const entries = (page.files ?? []).flatMap((src) => {
		if (!existsSync(src)) throw new Error(`${page.path}: ${src} (for ${page.zip}) does not exist`);
		if (!statSync(src).isDirectory()) return [{ name: basename(src), data: readFileSync(src) }];
		return walk(src).map((f) => ({ name: `${basename(src)}/${relative(src, f)}`, data: readFileSync(f) }));
	});
	return zip(entries);
}

// --- The build

const walk = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true })
		.flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
		.sort();

/** Removes what the last build wrote (and the folders that leaves empty), never a source file. */
function clean() {
	if (!existsSync(MANIFEST)) return;
	const files: string[] = JSON.parse(readFileSync(MANIFEST, "utf8"));
	for (const f of files) rmSync(join(OUT, f), { force: true });
	const dirs = [...new Set(files.map((f) => dirname(join(OUT, f))))].sort((a, b) => b.length - a.length);
	for (const d of dirs) if (d !== OUT && existsSync(d) && readdirSync(d).length === 0) rmdirSync(d);
	rmSync(MANIFEST);
}

/** Every page of content/, the files the site serves besides them, and the link check over all of it. */
export async function buildSite(): Promise<{ pages: number; broken: string[] }> {
	const facts: Record<string, unknown> = JSON.parse(readFileSync(`${CONTENT}/facts.json`, "utf8"));
	const layout = readFileSync(`${CONTENT}/_layout.html`, "utf8");
	const pages = walk(CONTENT)
		.filter((f) => f.endsWith(".md"))
		.map((f) => readPage(f));
	const seen = new Set<string>();
	for (const p of pages) {
		if (seen.has(p.path) || p.path === "/") throw new Error(`site: two pages at ${p.path}`);
		seen.add(p.path);
	}
	const nav = navigation(pages);
	const out = new Map<string, string | Buffer>();
	out.set("/", landing(readFileSync(`${CONTENT}/index.html`, "utf8"), layout, nav, facts));
	for (const p of pages) {
		out.set(p.path, render(p, layout, nav, facts));
		if (p.zip) out.set(`${p.path}${p.zip}`, zipFor(p));
	}

	clean();
	const written: string[] = [];
	for (const [path, data] of out) {
		const file = path.endsWith("/") ? `${path}index.html` : path;
		mkdirSync(dirname(join(OUT, file)), { recursive: true });
		writeFileSync(join(OUT, file), data);
		written.push(file.slice(1));
	}
	writeFileSync(MANIFEST, JSON.stringify(written));

	// Everything else in site/ (the stylesheet, the scripts, fonts and screenshots) is a file a page may link to.
	const all = new Map<string, string>();
	for (const [path, data] of out) all.set(path, typeof data === "string" ? data : "");
	for (const f of walk(OUT)) {
		const path = `/${relative(OUT, f)}`.replace(/\/index\.html$/, "/");
		if (!all.has(path)) all.set(path, "");
	}
	return { pages: [...out.keys()].filter(isPage).length, broken: checkLinks(all) };
}
