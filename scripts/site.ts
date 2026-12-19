// The website at maywind.app: Markdown pages in content/ rendered into site/ with one shared layout
// (content/_layout.html), which a static-assets Worker serves (wrangler.site.jsonc). scripts/build.ts runs it.
//
// A page is content/<path>.md (or content/<path>/index.md) with a front-matter block between --- lines. Facts only the
// owner knows live in content/facts.json and are written as {{fact:name}}; one that is missing or empty fails the
// build, so nothing ships with a placeholder. The landing page (content/index.html) keeps its hand-written body and
// gets the shared header and footer in its <!--#header--> and <!--#footer--> slots.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix, relative } from "node:path";
import { crc32 } from "node:zlib";
import { Marked, type MarkedToken, Parser, TextRenderer, type Token } from "marked";
import { PRESETS } from "../admin/src/presets.ts";
import {
	EVENT_TYPES,
	FLUSH_INTERVAL_MS,
	LEGACY_BODY_BYTES,
	MAX_BATCH_BYTES,
	MAX_BODY_BYTES,
	MAX_DETAIL,
	MAX_EVENTS,
	MAX_EXPERIMENTS,
	MAX_FIELD_TEXT,
	MAX_FIELDS,
	MAX_MESSAGE,
	MAX_QUEUE,
	MAX_QUEUE_BYTES,
	NAME,
	NAMED,
	NEW_SESSION_AFTER_MS,
	PATHS,
	PLATFORMS,
	problem,
	RUNTIMES,
	STATUS,
} from "../sdk/wire.ts";
import { MAX_HOURLY_DAYS, METRICS, type MetricDef, SEGMENTS, type Unit } from "../src/catalogue.ts";
import { openapi } from "../src/openapi.ts";
import { ROLES } from "../src/roles.ts";
import { needsEveryGame, ROUTES, type Route, refusesTokens } from "../src/routes.ts";
import { TOOLS } from "../src/tools.ts";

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

type Link = { label: string; href: string; newTab?: boolean };
type Menu = { label: string; href?: string; items?: Link[]; newTab?: boolean };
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
	const have = new Set(["/", "/sitemap.xml", ...pages.map((p) => p.path)]);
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
				{ label: "Showcase", href: "/showcase/" },
				{ label: "Compare", href: "/compare/" },
				{ label: "Changelog", href: "/changelog/" },
				{ label: "FAQ", href: "/faq/" },
			],
		},
		{ label: "Live demo", href: demo(), newTab: true },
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
				{ label: "Showcase", href: "/showcase/" },
				{ label: "FAQ", href: "/faq/" },
				{ label: "Changelog", href: "/changelog/" },
			],
		},
		{
			label: "Company",
			links: [
				{ label: "About", href: "/about/" },
				{ label: "Story", href: "/story/" },
				{ label: "Press", href: "/press/" },
				{ label: "Contact", href: "/contact/" },
				{ label: "Sitemap", href: "/sitemap.xml" },
			],
		},
		{
			label: "Support",
			links: [
				{ label: "Support", href: "/support/" },
				{ label: "Status", href: "https://status.maywind.app/status/" },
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
				{ label: "Certifications", href: "/trust/certifications/" },
			],
		},
	]
		.map((c) => ({ ...c, links: keep(c.links) }))
		.filter((c) => c.links.length);
	return { header, footer, pages };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const link = (l: Link, current: string, cls = "") =>
	`<a${cls ? ` class="${cls}"` : ""} href="${esc(l.href)}"${l.newTab ? ' target="_blank" rel="noopener"' : ""}${l.href === current ? ' aria-current="page"' : ""}>${esc(l.label)}</a>`;

function headerNav(nav: Nav, current: string): string {
	const items = nav.header.map((m) => {
		if (!m.items?.length) return `<li>${link({ label: m.label, href: m.href ?? "/", newTab: m.newTab }, current)}</li>`;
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

/** Whether a token is of this type. marked types a token as one of its own or a generic one (an extension's), so
 *  its type field alone doesn't narrow it. */
const is = <T extends MarkedToken["type"]>(t: Token, type: T): t is Extract<MarkedToken, { type: T }> =>
	t.type === type;

/** A heading's id as GitHub makes it, so a README's own #links still land: lower case, punctuation dropped, spaces
 *  as hyphens. */
const slug = (s: string) =>
	s
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s_-]/gu, "")
		.replace(/\s/g, "-") || "section";

/** Where a link or an image may point: this site (a path, an anchor or a relative address), http(s) or mailto. */
const SAFE_LINK = /^(https?:|mailto:|[/#.?]|[^:]*$)/i;
const safeLink = (href: string) => {
	if (!SAFE_LINK.test(href.trim())) throw new Error(`a link to "${href}": links go to this site, http(s) or mailto`);
};

/** Markdown to HTML: every heading gets an id (its own, written "## Title {#id}", or one made from its text) and a
 *  link to itself, and a table scrolls sideways on a small screen. HTML written in the Markdown is shown as text, as
 *  our pages never need it and a stray tag (a "<summary>" in a sentence) would break the page, and a link to any
 *  other scheme (javascript:, data:) fails the build. */
export function markdown(src: string): string {
	const seen = new Map<string, number>();
	const md = new Marked({ gfm: true, async: false });
	md.use({
		walkTokens(token) {
			if (is(token, "link") || is(token, "image")) safeLink(token.href);
		},
		renderer: {
			html: ({ text }) => esc(text),
			// [Play](https://… "button") is drawn as a button, and "button primary" as the page's main one. Any other link is
			// marked's own.
			link({ href, title, tokens }) {
				if (title !== "button" && title !== "button primary") return false;
				const cls = title === "button" ? "btn" : "btn primary";
				return `<a class="${cls}" href="${esc(href)}">${this.parser.parseInline(tokens)}</a>`;
			},
			heading({ tokens, depth }) {
				let own: string | undefined;
				const last = tokens.at(-1);
				const mark = last && is(last, "text") ? last.text.match(/\s*\{#([\w-]+)\}$/) : null;
				if (last && is(last, "text") && mark) {
					own = mark[1];
					tokens = [...tokens.slice(0, -1), { ...last, text: last.text.slice(0, mark.index), tokens: undefined }];
				}
				let id = own ?? slug(plain(tokens));
				if (!own) {
					const n = seen.get(id) ?? 0;
					seen.set(id, n + 1);
					if (n) id = `${id}-${n}`;
				}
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

/** Plain text of Markdown tokens, for search engines' data and the search index. */
const plain = (tokens: Token[]) => {
	// A renderer used on its own isn't told its parser, and a link or emphasis inside it reads its tokens through it.
	const parser = new Parser();
	const text = new TextRenderer();
	text.parser = parser;
	return parser.parseInline(tokens, text);
};

/** FAQPage data from ### questions and the answers under them. */
function faqData(body: string): string {
	const questions: { name: string; answer: string[] }[] = [];
	let at: { name: string; answer: string[] } | null = null;
	for (const token of new Marked().lexer(body)) {
		if (is(token, "heading")) {
			at = token.depth === 3 ? { name: plain(token.tokens), answer: [] } : null;
			if (at) questions.push(at);
		} else if (at && is(token, "paragraph")) at.answer.push(plain(token.tokens));
		else if (at && is(token, "list"))
			// A list item holds blocks; their inline tokens are what reads as text.
			at.answer.push(
				token.items.map((i) => plain(i.tokens.flatMap((t) => ("tokens" in t && t.tokens ? t.tokens : [t])))).join("; "),
			);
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

/** Writes in the owner's facts, escaped where they go straight into HTML (the layout, the landing page; a page's
 *  Markdown escapes its own). One that is unknown or empty throws, naming it. */
function withFacts(s: string, facts: Record<string, unknown>, where: string, html = false): string {
	const out = s.replace(/\{\{fact:([\w-]+)\}\}/g, (_, name: string) => {
		const v = facts[name];
		const text = typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "";
		if (!text.trim()) throw new Error(`${where}: {{fact:${name}}} is not in content/facts.json, or is empty`);
		return html ? esc(text) : text;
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

/** A page's body with the facts written in, and the tables made from the code in its slots: the pages below it
 *  ({{pages}}), the MCP tools ({{tools}}) and what a game may send ({{wire_limits}}). */
const resolve = (page: Page, nav: Nav, facts: Record<string, unknown>) =>
	withFacts(page.body, facts, page.path)
		.replace("{{pages}}", () => children(page, nav.pages))
		.replace("{{tools}}", () => mcpToolTable())
		.replace("{{wire_limits}}", () => wireLimitsTable());

/** Where a page's Markdown copy is served: /docs/metrics/ has /docs/metrics.md. */
const mdPath = (path: string) => (path === "/" ? "/index.md" : `${path.slice(0, -1)}.md`);

/** A page as Markdown, for AI assistants and llms.txt: its title, its description, then its body. */
function markdownCopy(page: Page, nav: Nav, facts: Record<string, unknown>): string {
	const body = resolve(page, nav, facts).replace(/ \{#[\w-]+\}$/gm, "");
	return `# ${withFacts(page.title, facts, page.path)}\n\n> ${withFacts(page.description, facts, page.path)}\n\n${body.trim()}\n`;
}

/** A page that needs a lawyer's review and hasn't had it: it says "Draft". */
const isDraft = (page: Page, facts: Record<string, unknown>) =>
	(page.draft || page.path.startsWith("/legal/")) && facts.legal_reviewed !== true;

export function render(page: Page, layout: string, nav: Nav, facts: Record<string, unknown>): string {
	check(page);
	const title = withFacts(page.title, facts, page.path);
	const description = withFacts(page.description, facts, page.path);
	if (description.length > 160)
		throw new Error(`${page.path}: the description is ${description.length} characters; keep it to 160`);
	const body = resolve(page, nav, facts);
	const draft = isDraft(page, facts);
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
			head: [
				`<link rel="alternate" type="text/markdown" href="${mdPath(page.path)}">`,
				page.faq ? faqData(body) : "",
			].join(""),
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
		true,
	);
}

/** The landing page: its own body, with the shared header and footer in its slots. */
export function landing(source: string, layout: string, nav: Nav, facts: Record<string, unknown>): string {
	const chrome = render({ path: "/", title: "x", description: "x", section: "", body: "" }, layout, nav, facts);
	let out = withFacts(source, facts, "content/index.html", true);
	for (const tag of ["header", "footer"]) {
		const part = chrome.match(new RegExp(`<${tag} class="site-${tag}"[\\s\\S]*?</${tag}>`))?.[0];
		if (!part) throw new Error(`content/_layout.html: no <${tag} class="site-${tag}">`);
		if (!out.includes(`<!--#${tag}-->`)) throw new Error(`content/index.html: no <!--#${tag}--> slot`);
		out = out.replace(`<!--#${tag}-->`, () => part);
	}
	return out;
}

// --- Docs generated from the code, so they can't drift from it

/** Text from the code inside Markdown: characters Markdown would read as markup are escaped. */
const literal = (s: string) => s.replace(/[\\`*_[\]<>|]/g, "\\$&");
const MAX_ON_ONE_LINE = 70;

const UNITS: Record<Unit, string> = {
	count: "a count",
	percent: "a percentage",
	seconds: "seconds",
	ms: "milliseconds",
	mb: "megabytes",
	money: "money, in the game's reporting currency or each sale's own",
	number: "a number",
};
const NEEDS = {
	funnel: "a saved funnel (`funnel=<id>`)",
	retention: "a start event and a return event (`start=` and `back=`)",
	field: "the name of a numeric event field (`field=<name>`)",
} as const;

/** The metrics reference: every metric in src/catalogue.ts, by group. */
export function metricsPage(metrics: MetricDef[] = METRICS): Page {
	const tool = TOOLS.find((t) => t.name === "get_metric");
	const route = ROUTES.find((r) => r.method === "GET" && r.path === "/games/:game/metrics/:metric");
	if (!tool || !route) throw new Error("site: the metrics reference needs the get_metric tool and the metric route");
	const groups = [...new Set(metrics.map((m) => m.group))];
	const entry = (m: MetricDef) => {
		const facts = [
			`**Id:** \`${m.id}\``,
			`**Unit:** ${m.unit} (${UNITS[m.unit]})`,
			`**Breakdowns:** ${m.dims?.length ? m.dims.join(", ") : "none"}`,
			m.good ? `**Good direction:** ${m.good === "up" ? "Higher is better" : "Lower is better"}` : "",
			m.hourly ? `**By the hour:** yes, for up to ${MAX_HOURLY_DAYS} days (\`grain=hour\`)` : "",
			m.needs ? `**Needs:** ${NEEDS[m.needs]}` : "",
			m.event === "custom" ? "**Needs:** an event name (`event=`), exact or a prefix ending in `*`" : "",
			m.event === "currency" ? "**Narrows to:** one currency (`event=`)" : "",
			m.event === "text" ? "**Searches:** error messages (`event=`)" : "",
			m.additive ? "**Adds up:** days and breakdown groups can be summed" : "",
		].filter(Boolean);
		return [
			`### ${m.title} {#${m.id}}`,
			literal(m.about),
			facts.map((f) => `- ${f}`).join("\n"),
			`In the [REST API](/docs/api/#${operationId(route)}): \`GET /api/games/{game}/metrics/${m.id}\`. Over MCP: the \`${tool.name}\` tool with \`metric: "${m.id}"\`.`,
		].join("\n\n");
	};
	return {
		path: "/docs/metrics/",
		title: "Metrics reference",
		description: `Every metric Maywind charts, ${metrics.length} of them: what each one counts, its unit and breakdowns, and how to read it from the API or MCP.`,
		section: "Analysis",
		order: 50,
		body: [
			`Maywind has ${metrics.length} metrics in ${groups.length} groups. Every chart, the Overview's headline figures, alerts and the agent read them from the same definitions, written here from the catalogue in the code. Each one can be filtered by ${SEGMENTS.join(", ")}.`,
			...groups.flatMap((g) => [`## ${g}`, ...metrics.filter((m) => m.group === g).map(entry)]),
		].join("\n\n"),
	};
}

/** The OpenAPI operation id of a route, as src/openapi.ts names it. */
const operationId = (r: { method: string; path: string }) =>
	(`${r.method.toLowerCase()} ${r.path}`.match(/[A-Za-z0-9]+/g) ?? [])
		.map((word, i) => (i ? word[0].toUpperCase() + word.slice(1) : word))
		.join("");

/** An object from parsed JSON, or an empty one: openapi() describes itself as plain JSON. */
const rec = (v: unknown): Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v)) : {};
const str = (v: unknown) => (typeof v === "string" ? v : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const API_ORIGIN = "https://maywind.example.com";

/** Who may call a route: the roles from the role table in src/roles.ts, and the rules src/routes.ts adds on top. */
const who = (route: Route | undefined, need: string) => {
	if (need === "public") return "anyone, without signing in";
	const roles = Object.entries(ROLES).find(([action]) => action === need)?.[1] ?? [];
	const scope =
		route && needsEveryGame(route) ? roles.map((r) => (r === "admin" ? "admin with access to every game" : r)) : roles;
	const tokens =
		route && refusesTokens(route)
			? "members and the admin token only; API tokens are refused"
			: need === "read"
				? ""
				: "an API token needs write access";
	return [scope.join(", "), tokens].filter(Boolean).join("; ");
};

/** The REST API reference: every route of the OpenAPI document (src/openapi.ts, made from ROUTES), by tag. */
function apiPage(): Page {
	const doc = rec(openapi(API_ORIGIN));
	const ops: { tag: string; method: string; path: string; op: Record<string, unknown> }[] = [];
	for (const [path, methods] of Object.entries(rec(doc.paths)))
		for (const [method, op] of Object.entries(rec(methods)))
			ops.push({ tag: str(list(rec(op).tags)[0]), method: method.toUpperCase(), path, op: rec(op) });
	const tags = list(doc.tags).map((t) => str(rec(t).name));
	const cell = (s: string) => literal(s).replace(/\n/g, " ");
	const entry = ({ method, path, op }: (typeof ops)[number]) => {
		const role = str(op["x-maywind-role"]);
		const route = ROUTES.find((r) => r.method === method && `/api${r.path.replace(/:(\w+)/g, "{$1}")}` === path);
		const audit = str(op["x-maywind-audit"]);
		const params = list(op.parameters).map(rec);
		const body = rec(rec(rec(rec(rec(op.requestBody).content)["application/json"]).schema).properties);
		const url = `${API_ORIGIN}${path}`;
		const curl = [
			`curl${method === "GET" ? "" : ` -X ${method}`} "${url}"`,
			role === "public" ? "" : '  -H "Authorization: Bearer $MAYWIND_TOKEN"',
			Object.keys(body).length
				? `  -H "content-type: application/json" \\\n  -d '${JSON.stringify(Object.fromEntries(Object.keys(body).map((k) => [k, "…"])))}'`
				: "",
		]
			.filter(Boolean)
			.join(" \\\n");
		return [
			`### ${method} ${path} {#${str(op.operationId)}}`,
			literal(str(op.summary)),
			`Role: \`${role}\` (${who(route, role)}).${audit ? ` Written to the audit log as \`${audit}\`.` : ""}`,
			params.length
				? `| Parameter | In | What it is |\n| --- | --- | --- |\n${params
						.map((p) => `| \`${str(p.name)}\` | ${str(p.in)} | ${cell(str(p.description) || "Required.")} |`)
						.join("\n")}`
				: "",
			Object.keys(body).length
				? `| Body field | What it is |\n| --- | --- |\n${Object.entries(body)
						.map(([name, v]) => `| \`${name}\` | ${cell(str(rec(v).description))} |`)
						.join("\n")}`
				: "",
			`\`\`\`sh\n${curl}\n\`\`\``,
		]
			.filter(Boolean)
			.join("\n\n");
	};
	return {
		path: "/docs/api/",
		title: "REST API reference",
		description:
			"Every route of the Maywind admin API: what it does, the role it needs, its parameters and a curl example.",
		section: "REST API",
		order: 50,
		body: [
			"Everything the admin does goes through this API, and so can your scripts. Send an API token (made on the admin's **Tokens** page; it starts with `mw_`) or the admin token as `Authorization: Bearer …`; the admin itself uses its session cookie. Replace the address with your own deployment's.",
			`The same reference is served as OpenAPI 3.1 at \`/api/openapi.json\` on every deployment, made from the same route table as this page. A route answers 401 without a token, 403 when the token's role is not enough, and 400 with \`{ "error": "…" }\` saying what to fix.`,
			...tags.flatMap((tag) => [
				`## ${tag === "openapi.json" ? "OpenAPI document" : `${tag[0].toUpperCase()}${tag.slice(1)}`}`,
				...ops.filter((o) => o.tag === tag).map(entry),
			]),
		].join("\n\n"),
	};
}

/** A size in bytes as people read it: 4 MiB, 64 KiB, or 60,000. */
const bytes = (n: number) =>
	n % 1_048_576 === 0 ? `${n / 1_048_576} MiB` : n % 1024 === 0 ? `${n / 1024} KiB` : n.toLocaleString("en-US");

/** What a game may send, from sdk/wire.ts: the events reference and the self-hosting limits show the same table.
 *  The explanations are Markdown. */
const WIRE_LIMITS: [string, string | number, string][] = [
	["Events per batch", MAX_EVENTS, "The most events one batch may carry."],
	["Bytes per batch", bytes(MAX_BATCH_BYTES), "Encoded JSON; browsers refuse a keepalive request over 64 KiB."],
	[
		"Bytes per request",
		bytes(MAX_BODY_BYTES),
		`The most the event endpoint reads from \`${PATHS.events}?k=<key>\`; ${bytes(LEGACY_BODY_BYTES)} without the key in the address.`,
	],
	["Fields per event", MAX_FIELDS, "Named values on one event."],
	["Field text", MAX_FIELD_TEXT, "Characters a field's string keeps."],
	["Error message", MAX_MESSAGE, "Characters an error's message keeps."],
	["Error detail", MAX_DETAIL, "Characters of stack an error keeps."],
	[
		"Queue",
		MAX_QUEUE,
		`Events an SDK keeps while offline (and at most ${bytes(MAX_QUEUE_BYTES)} bytes); the oldest go first.`,
	],
	["Send interval", `${FLUSH_INTERVAL_MS / 1000} s`, "How often an SDK sends what it has queued."],
	[
		"New session after",
		`${NEW_SESSION_AFTER_MS / 60_000} min`,
		"In the background this long, a game starts a new session.",
	],
	["Running experiments", MAX_EXPERIMENTS, "The most experiments a game may run at once."],
];

const wireLimitsTable = () =>
	`| Limit | Value | What it means |\n| --- | --- | --- |\n${WIRE_LIMITS.map(([what, value, why]) => `| ${what} | ${value} | ${why} |`).join("\n")}`;

/** The MCP tools, from src/tools.ts: each one's name, the question it answers, and whether it changes anything. */
type ToolInfo = { name: string; title: string; annotations: { readOnlyHint: boolean; idempotentHint: boolean } };
export const mcpToolTable = (tools: readonly ToolInfo[] = TOOLS) =>
	`| Tool | What it is for | Reads or changes |\n| --- | --- | --- |\n${tools
		.map(
			(t) =>
				`| \`${t.name}\` | ${literal(t.title)} | ${t.annotations.readOnlyHint ? "Reads" : t.annotations.idempotentHint ? "Changes; safe to retry" : "Changes"} |`,
		)
		.join("\n")}`;

/** Facts the code knows, written {{fact:name}} like the owner's and merged over content/facts.json, so no page copies
 *  a count or a limit by hand. */
export function codeFacts(
	metrics: readonly MetricDef[] = METRICS,
	tools: readonly { name: string }[] = TOOLS,
): Record<string, string | number> {
	const names = tools.map((t) => `\`${t.name}\``);
	return {
		metric_count: metrics.length,
		metric_groups: new Set(metrics.map((m) => m.group)).size,
		dashboard_count: PRESETS.length,
		mcp_tools: tools.length,
		mcp_tool_names: names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join(""),
		max_events: MAX_EVENTS,
		max_batch_bytes: bytes(MAX_BATCH_BYTES),
		max_body: bytes(MAX_BODY_BYTES),
		legacy_body: bytes(LEGACY_BODY_BYTES),
		max_fields: MAX_FIELDS,
		max_field_text: MAX_FIELD_TEXT,
		max_message: MAX_MESSAGE,
		max_detail: MAX_DETAIL,
		max_queue: MAX_QUEUE,
		max_queue_bytes: bytes(MAX_QUEUE_BYTES),
		max_experiments: MAX_EXPERIMENTS,
	};
}

/** The events reference: the wire format from sdk/wire.ts, and every refusal problem() gives. */
function eventsPage(): Page {
	const contract: { problem?: { event?: unknown }[] } = JSON.parse(readFileSync("sdk/contract.json", "utf8"));
	// The contract's worked cases cover every branch of problem(); the answers are problem()'s own, worked out now.
	const examples = new Map<string, string>();
	for (const c of contract.problem ?? []) {
		const event = rec(c.event);
		const answer = problem(event);
		const json = JSON.stringify(event);
		if (answer && json.length <= MAX_ON_ONE_LINE * 3 && (examples.get(answer)?.length ?? Infinity) > json.length)
			examples.set(answer, json);
	}
	const NAMES: Record<string, string> = {
		session_start: "none",
		session_end: "none",
		error: "the message, cut to MAX_MESSAGE characters",
	};
	return {
		path: "/docs/events/",
		title: "Event reference",
		description:
			"What a game sends to Maywind: event types, statuses, names, limits, and every reason an event is refused.",
		section: "Events",
		order: 50,
		body: [
			`Every SDK sends the same events, in batches, to \`${PATHS.events}\` on your deployment, and reads remote config from \`${PATHS.config}\`. This page is written from \`sdk/wire.ts\`, the contract the SDKs and the Worker share, so it always says what they do.`,
			"## Event types",
			`| Type | Name | Statuses |\n| --- | --- | --- |\n${EVENT_TYPES.map((t) => {
				const statuses: readonly string[] = Object.entries(STATUS).find(([type]) => type === t)?.[1] ?? [];
				const name = NAMES[t] ?? (NAMED.includes(t) ? "required" : "none");
				return `| \`${t}\` | ${name} | ${statuses.length ? statuses.map((s) => `\`${s}\``).join(", ") : "none"} |`;
			}).join("\n")}`,
			`An error with no status is an \`error\`. A name is letters, digits and \`_ . : / -\`, 1 to 64 characters (\`${literal(NAME.source)}\`), and so is an item and a field's name.`,
			"## Where it runs",
			`Each install reports its platform, one of ${PLATFORMS.map((p) => `\`${p}\``).join(", ")}, and its runtime: ${RUNTIMES.map((r) => `\`${r}\``).join(" or ")}. The SDKs detect both.`,
			"## Limits",
			wireLimitsTable(),
			"## Why an event is refused",
			"An SDK checks each event before it queues it and drops one the Worker would refuse, because one refused event takes its whole batch with it. Both ask the same function, `problem()` in `sdk/wire.ts`. These are its answers, with an event that gets each one:",
			`| Answer | For example |\n| --- | --- |\n${[...examples]
				.map(([answer, json]) => `| ${literal(answer)} | \`${json.replace(/\|/g, "\\|")}\` |`)
				.join("\n")}`,
		].join("\n\n"),
	};
}

/** A repository Markdown file's relative links, made to work on the website: to the page a file is now (and a link
 *  that reads as its own file name reads as that page), or else to the file in the repository. */
function relink(
	src: string,
	file: string,
	repository: string,
	pageOf: (path: string) => { href: string; label: string } | undefined = () => undefined,
): string {
	return src.replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (all, label: string, target: string) => {
		if (/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(target)) return all;
		const [name, anchor] = target.split("#");
		const path = posix.normalize(posix.join(posix.dirname(file), name));
		const page = pageOf(path);
		const to = page ? page.href : `${repository}/blob/main/${path}`;
		return `[${page && label === target ? page.label : label}](${to}${anchor ? `#${anchor}` : ""})`;
	});
}

/** The SDK READMEs as docs pages. A link to another README goes to its page; any other file, to the repository. */
const SDKS = [
	{
		name: "ts",
		file: "sdk/README.md",
		title: "TypeScript",
		about: "web games, itch.io, Capacitor, Electron and Tauri",
	},
	{ name: "rust", file: "sdk/rust/README.md", title: "Rust", about: "Bevy, macroquad, Fyrox and custom engines" },
	{ name: "swift", file: "sdk/swift/README.md", title: "Swift", about: "iOS, iPadOS, macOS, tvOS and visionOS games" },
	{
		name: "godot",
		file: "sdk/godot/addons/maywind/README.md",
		title: "Godot",
		about: "Godot 4.2 and newer, every export target",
	},
	{
		name: "cpp",
		file: "sdk/cpp/README.md",
		title: "C and C++",
		about: "custom engines, SDL, raylib and anything with a C FFI",
	},
];

function sdkPages(repository: string): Page[] {
	const pages = SDKS.map((s, i): Page => {
		const src = readFileSync(s.file, "utf8");
		const body = relink(src.replace(/^# .+\n+/, ""), s.file, repository, (path) => {
			const page = SDKS.find((other) => other.file === path);
			return page && { href: `/docs/sdks/${page.name}/`, label: `the ${page.title} SDK` };
		});
		return {
			path: `/docs/sdks/${s.name}/`,
			// sdk/README.md opens with the overview of all five, which /docs/sdks/ is here: its page is the TypeScript SDK's.
			title: s.name === "ts" ? "Maywind for TypeScript" : (src.match(/^# (.+)$/m)?.[1] ?? `Maywind for ${s.title}`),
			description: `The ${s.title} SDK for ${s.about}: setup, events, remote config and A/B tests.`,
			section: "SDKs",
			order: 10 + i,
			body,
		};
	});
	const index: Page = {
		path: "/docs/sdks/",
		title: "SDKs",
		description: "Five SDKs, one contract: TypeScript, Rust, Swift, Godot, and C and C++ all send the same events.",
		section: "SDKs",
		order: 0,
		body: "Five SDKs send a game's events to your Maywind and bring its remote config and A/B tests back. They share one contract, so a game reports the same way whichever it uses. The TypeScript SDK is the reference, and the others are ports of it.\n\n{{pages}}",
	};
	return [index, ...pages];
}

/** The changelog page, from CHANGELOG.md (kept by hand, a section a day). */
const INTRO =
	"Every change you would notice, running Maywind or sending it events, by the day it landed. The same list is [CHANGELOG.md]({{fact:repository}}/blob/main/CHANGELOG.md) in the repository and a [Markdown copy](/changelog.md) for AI assistants, and every commit is in the [history]({{fact:repository}}/commits/main).";

function changelogPage(): Page {
	const src = readFileSync("CHANGELOG.md", "utf8");
	return {
		path: "/changelog/",
		title: "Changelog",
		description: "What changed in Maywind, newest first, a day at a time.",
		section: "Resources",
		body: `${INTRO}\n\n${src.slice(src.indexOf("\n## ") + 1)}`, // the page's intro stands in for the file's
	};
}

/** A page made from one of the repository's own docs, as the SDK pages are from their READMEs, so the two never
 *  drift. Its title, description and place are the page's; the text is the file's, with what reads as the repository
 *  rather than the website swapped (each swap must still find its text, so a changed doc fails the build instead). */
export type RepoDoc = Omit<Page, "body"> & {
	file: string;
	intro?: string;
	swap?: [string, string][];
	/** Turns the file into the page's Markdown when its layout is not a page's. */
	shape?: (src: string) => string;
};

/** GLOSSARY.md's language as a page: each group a section and each term a heading with its definition. The words to
 *  avoid and how the code is built are for the people writing it, so they stay in the file. */
function glossaryShape(src: string): string {
	const from = src.indexOf("## Language"),
		to = src.indexOf("### How it is built");
	if (from < 0 || to < 0) throw new Error("GLOSSARY.md: the site reads its ## Language up to ### How it is built");
	return src
		.slice(from, to)
		.replace(/^## Language\n+/, "")
		.replace(/^### /gm, "## ")
		.replace(/^\*\*(.+)\*\*:\n/gm, "### $1\n\n")
		.replace(/^_Avoid_:.*\n?/gm, "");
}

export const REPO_DOCS: RepoDoc[] = [
	{
		file: "GLOSSARY.md",
		path: "/docs/glossary/",
		title: "Glossary",
		description: "The words Maywind uses for games, installs, events, metrics, experiments and members, in one list.",
		section: "Getting started",
		order: 4,
		intro:
			"These are the words the admin, the API and these docs share. An **install** is one copy of a game on one device, and it is what Maywind counts. It is never called a user or a player in a number.",
		shape: glossaryShape,
	},
	{
		file: "doc/celld.md",
		path: "/docs/self-hosting/celld/",
		title: "celld",
		description:
			"Run Maywind on your own machines with celld, with the database replicated to your own S3, R2, Google Cloud Storage or Azure bucket.",
		section: "Self-hosting",
		order: 4,
		swap: [
			["in this project (gitignored)", "in the checkout (gitignored)"],
			["This project has esbuild", "Maywind has esbuild"],
			["From this project, on a machine", "From a checkout of Maywind, on a machine"],
		],
	},
	{
		file: "doc/data.md",
		path: "/docs/data/warehouse/",
		title: "Warehouse recipes",
		description:
			"The files and schema of the daily export, and how to load them into BigQuery, DuckDB, ClickHouse and Metabase.",
		section: "Data",
		order: 3,
		swap: [
			["This guide describes", "This page describes"],
			["[Data in the README](../README.md#data)", "[Exports](/docs/data/exports/)"],
			["see the known limits in the README.", "see [Exports](/docs/data/exports/#limits)."],
		],
	},
];

export function repoDoc(doc: RepoDoc, src: string, repository: string): Page {
	const { file, intro, swap = [], shape = (s: string) => s.replace(/^# .+\n+/, ""), ...page } = doc;
	let body = shape(src);
	for (const [from, to] of swap) {
		if (!body.includes(from)) throw new Error(`${file}: the site swaps "${from}", which is no longer there`);
		body = body.replace(from, () => to);
	}
	return { ...page, body: `${intro ? `${intro}\n\n` : ""}${relink(body, file, repository)}` };
}

/** Every page made from the code rather than written in content/. */
const generated = (facts: Record<string, unknown>): Page[] => [
	metricsPage(),
	apiPage(),
	eventsPage(),
	...sdkPages(str(facts.repository)),
	...REPO_DOCS.map((d) => repoDoc(d, readFileSync(d.file, "utf8"), str(facts.repository))),
	changelogPage(),
];

// --- Files for search, AI assistants and crawlers

/** Plain text of a page's body, for the search index. */
const textOf = (html: string) =>
	html
		.replace(/<a class="anchor"[^>]*>#<\/a>/g, "")
		.replace(/<[^>]+>/g, " ")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, "&")
		.replace(/\s+/g, " ")
		.trim();

const SEARCH_TEXT = 20_000;

function llms(pages: Page[], nav: Nav, facts: Record<string, unknown>): { index: string; full: string } {
	const docs = docsOrder(pages);
	const rest = pages.filter((p) => !p.path.startsWith("/docs/")).sort((a, b) => a.path.localeCompare(b.path));
	const line = (p: Page) =>
		`- [${withFacts(p.title, facts, p.path)}](${ORIGIN}${mdPath(p.path)}): ${withFacts(p.description, facts, p.path)}`;
	const index = [
		"# Maywind",
		"> Source-available game analytics for indie developers: players, retention, funnels, revenue, remote config and A/B tests, in one Cloudflare Worker you run yourself. It stores nothing personal.",
		`Every page of ${ORIGIN} but the landing page has a Markdown copy at its address with .md in place of the last slash; they are listed here, and this file stands for the landing page. llms-full.txt is all the docs in one file. The source is at ${str(facts.repository)}.`,
		`## Docs\n\n${docs.map(line).join("\n")}`,
		`## Optional\n\n${rest.map(line).join("\n")}`,
	].join("\n\n");
	const full = [
		"# Maywind docs",
		...docs.map((p) => `Source: ${ORIGIN}${p.path}\n\n${markdownCopy(p, nav, facts).trim()}`),
	].join("\n\n---\n\n");
	return { index: `${index}\n`, full: `${full}\n` };
}

/** The docs pages in the sidebar's order. */
const docsOrder = (pages: Page[]) => {
	const rank = (s: string) => (DOCS_SECTIONS.includes(s) ? DOCS_SECTIONS.indexOf(s) : DOCS_SECTIONS.length);
	return pages
		.filter((p) => p.path.startsWith("/docs/"))
		.sort((a, b) => rank(a.section) - rank(b.section) || a.section.localeCompare(b.section) || byOrder(a, b));
};

const sitemap = (paths: string[]) =>
	`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths
		.sort()
		.map((p) => `\t<url><loc>${esc(`${ORIGIN}${p}`)}</loc></url>`)
		.join("\n")}\n</urlset>\n`;

/** RFC 9116. It must be renewed before it expires: every build sets Expires a year ahead. */
function securityTxt(facts: Record<string, unknown>, pages: Page[], now: Date): string {
	const expires = new Date(now);
	expires.setUTCFullYear(expires.getUTCFullYear() + 1);
	return [
		`Contact: ${withFacts("{{fact:contact_security}}", facts, "security.txt")}`,
		`Expires: ${expires.toISOString()}`,
		"Preferred-Languages: en",
		`Canonical: ${ORIGIN}/.well-known/security.txt`,
		pages.some((p) => p.path === "/security/") ? `Policy: ${ORIGIN}/security/` : "",
	]
		.filter(Boolean)
		.join("\n")
		.concat("\n");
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

/** Every address a page links to on this site, resolved against the page (#anchors dropped). */
const internalLinks = (path: string, html: string) =>
	Array.from(html.matchAll(/\s(?:href|src)="([^"]*)"/g), (m) => m[1])
		.filter((raw) => raw && !/^[a-z][a-z0-9+.-]*:/i.test(raw) && !raw.startsWith("//"))
		.map((raw) => decodeURIComponent(new URL(raw.replace(/&amp;/g, "&"), `https://site.invalid${path}`).pathname));

/** Words that may describe someone else's project as open source: celld, which runs Maywind on your own machines. */
const OPEN_SOURCE_ALLOWED = [
	"celld , Deno's open-source runtime for Workers apps",
	"celld is an open-source daemon from Deno",
];

/** The visible text of a page, as a reader sees it. */
const visible = (html: string) =>
	textOf(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, " ").replace(/&nbsp;/g, " "));

/** What every built page must be, checked on each build so a page that breaks a rule fails it: one h1; no script but
 *  this site's own files and ld+json data (which no browser runs); no inline event handlers; nothing fetched from
 *  another origin; Maywind never called open source (it is source-available); and every page linked from another.
 *  `pages` maps each address to its HTML, as checkLinks takes it. */
export function checkPages(pages: Map<string, string>): string[] {
	const problems: string[] = [];
	const linked = new Set<string>();
	for (const [path, html] of pages) {
		if (!isPage(path)) continue;
		for (const to of internalLinks(path, html)) if (to !== path) linked.add(to.replace(/\/index\.html$/, "/"));
		const h1s = html.match(/<h1[\s>]/g)?.length ?? 0;
		if (h1s !== 1) problems.push(`${path}: ${h1s} h1 elements; a page has one`);
		for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
			if (/\stype="application\/ld\+json"/i.test(tag)) continue;
			if (!/\ssrc="\/[a-z]/i.test(tag)) problems.push(`${path}: ${tag} is not a file of this site`);
		}
		for (const [tag] of html.matchAll(/<[a-z][^>]*\son[a-z]+\s*=[^>]*>/gi))
			problems.push(`${path}: ${tag} has an inline event handler`);
		for (const [, url] of html.matchAll(/<[a-z][^>]*\s(?:src|srcset|poster|data)="([^"]+)"/gi))
			if (/^(https?:)?\/\//i.test(url)) problems.push(`${path}: ${url} would be fetched from another origin`);
		for (const [tag] of html.matchAll(/<link\b[^>]*>/gi))
			if (
				/rel="(stylesheet|preload|icon|manifest|modulepreload|prefetch|preconnect|dns-prefetch)"/i.test(tag) &&
				/href="(https?:)?\/\//i.test(tag)
			)
				problems.push(`${path}: ${tag} would be fetched from another origin`);
		let text = visible(html);
		for (const allowed of OPEN_SOURCE_ALLOWED) text = text.replaceAll(allowed, "");
		if (/open[\s-]source/i.test(text)) problems.push(`${path} says "open source"; Maywind is source-available`);
	}
	for (const path of pages.keys())
		if (isPage(path) && path !== "/" && !linked.has(path)) problems.push(`${path}: no other page links to it`);
	return problems;
}

/** The files of site/ that are served: those site/.assetsignore (gitignore's syntax) doesn't drop. A path starts
 *  with /. */
export function served(paths: string[], assetsignore: string): string[] {
	const rules = assetsignore
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith("#"))
		.map((pattern) => {
			const dir = pattern.endsWith("/");
			const p = pattern.replace(/\/$/, "");
			const glob = p
				.replace(/^\//, "")
				.replace(/[.+^${}()|[\]\\]/g, "\\$&")
				.replace(/\*/g, "[^/]*")
				.replace(/\?/g, "[^/]");
			return new RegExp(`${p.includes("/") ? "^/" : "(^|/)"}${glob}${dir ? "/" : "(/|$)"}`);
		});
	return paths.filter((path) => !rules.some((r) => r.test(path)));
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
export async function buildSite(now = new Date()): Promise<{ pages: number; broken: string[] }> {
	const facts: Record<string, unknown> = {
		...JSON.parse(readFileSync(`${CONTENT}/facts.json`, "utf8")),
		...codeFacts(),
	};
	const layout = readFileSync(`${CONTENT}/_layout.html`, "utf8");
	const pages = [
		...walk(CONTENT)
			.filter((f) => f.endsWith(".md"))
			.map((f) => readPage(f)),
		...generated(facts),
	];
	const seen = new Set<string>();
	for (const p of pages) {
		if (seen.has(p.path) || p.path === "/") throw new Error(`site: two pages at ${p.path}`);
		seen.add(p.path);
	}
	const nav = navigation(pages);
	const out = new Map<string, string | Buffer>();
	out.set("/", landing(readFileSync(`${CONTENT}/index.html`, "utf8"), layout, nav, facts));
	const search: { title: string; path: string; section: string; text: string }[] = [];
	for (const p of pages) {
		const html = render(p, layout, nav, facts);
		out.set(p.path, html);
		out.set(mdPath(p.path), markdownCopy(p, nav, facts));
		const main = html.match(/<h1>[\s\S]*?<\/h1>([\s\S]*?)<\/main>/)?.[1] ?? "";
		search.push({
			title: withFacts(p.title, facts, p.path),
			path: p.path,
			section: p.section,
			text: textOf(main).slice(0, SEARCH_TEXT),
		});
		if (p.zip) out.set(`${p.path}${p.zip}`, zipFor(p));
	}
	const { index, full } = llms(pages, nav, facts);
	out.set("/search-index.json", JSON.stringify(search));
	out.set("/llms.txt", index);
	out.set("/llms-full.txt", full);
	out.set("/sitemap.xml", sitemap(["/", ...pages.map((p) => p.path)]));
	out.set("/robots.txt", `User-agent: *\nAllow: /\n\nSitemap: ${ORIGIN}/sitemap.xml\n`);
	out.set("/.well-known/security.txt", securityTxt(facts, pages, now));

	const html = new Map<string, string>();
	for (const [path, data] of out) if (typeof data === "string") html.set(path, data);
	const problems = checkPages(html);
	if (problems.length) throw new Error(`site: pages that break the site's rules:\n${problems.join("\n")}`);

	clean();
	const written: string[] = [];
	for (const [path, data] of out) {
		const file = path.endsWith("/") ? `${path}index.html` : path;
		mkdirSync(dirname(join(OUT, file)), { recursive: true });
		writeFileSync(join(OUT, file), data);
		written.push(file.slice(1));
	}
	writeFileSync(MANIFEST, JSON.stringify(written));

	// Everything else in site/ that is served (the stylesheet, the scripts, fonts and screenshots) is a file a page may
	// link to; a source or note that .assetsignore keeps out of the deploy is not.
	const all = new Map<string, string>();
	for (const [path, data] of out) all.set(path, typeof data === "string" ? data : "");
	// Wrangler never serves its own files: the ignore list, the headers and the redirects.
	const own = existsSync(`${OUT}/.assetsignore`) ? readFileSync(`${OUT}/.assetsignore`, "utf8") : "";
	const ignore = `/.assetsignore\n/_headers\n/_redirects\n${own}`;
	for (const file of served(
		walk(OUT).map((f) => `/${relative(OUT, f)}`),
		ignore,
	)) {
		const path = file.replace(/\/index\.html$/, "/");
		if (!all.has(path)) all.set(path, "");
	}
	return { pages: [...out.keys()].filter(isPage).length, broken: checkLinks(all) };
}
