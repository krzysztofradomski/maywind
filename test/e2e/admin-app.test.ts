// The admin app itself, run in a DOM (happy-dom) and talking to the real Worker: sign-in, every screen, the charts.

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { after, afterEach, before, type TestContext, test } from "node:test";
import { pathToFileURL } from "node:url";
import {
	type HTMLAnchorElement as PageAnchor,
	type HTMLButtonElement as PageButton,
	type Document as PageDocument,
	type HTMLElement as PageElement,
	type HTMLInputElement as PageInput,
	type Element as PageNode,
	Window,
} from "happy-dom";
import type { ComponentChild } from "preact";
import { build } from "vite";
import { type App, addDays, type Dashboard, fmt, type Game, type GameListItem } from "../../admin/src/lib.ts";
import { MAX_EVENTS, MAX_EXPERIMENTS, STATUS } from "../../sdk/wire.ts";
import { METRIC, type Unit } from "../../src/catalogue.ts";
import type { Experiment } from "../../src/config.ts";
import { type Assignment, append, type EventRow } from "../../src/db.ts";
import { DEMO_PARTS } from "../../src/demo.ts";
import type { Plan } from "../../src/explain.ts";
import type { RawEvent } from "../../src/export.ts";
import type { HistogramResult, Insight, SeriesResult, Summary } from "../../src/metrics.ts";
import { SDK_VERSIONS } from "../../src/metrics.ts";
import { EVENTS_RATE, MAX_AGE_MS, MAX_SKEW_MS, NAME_MAX, REFUSAL_REASONS } from "../../src/refusals.ts";
import type { Audience, ConfigRule } from "../../src/resolve.ts";
import { type Created, handle, localBindings, now, type Platform, type Served, today } from "../worker.ts";

// What the tests read from the Worker's replies.
type Games = { games: GameListItem[] };
type Overview = Summary & { insights: Insight[] };
type Boards = { dashboards: Dashboard[] };
type Tests = {
	experiments: (Experiment & { results: { variant: string; installs: number }[]; verdict: { sentence: string } })[];
};

const OUT = "test/.build";
let proxy: Platform,
	env: Env,
	win: Window,
	opened = false,
	session = "",
	jar = "",
	requests: string[] = [],
	files: string[] = [],
	copied = "",
	downloads: string[] = [],
	inFlight = new Set<Promise<Response>>(), // requests the Worker is still answering
	n = 0,
	charts: typeof import("./parts.ts"),
	preact: typeof import("preact"),
	// Cloudflare Access in front of the app: the settings that turn it on, the signed token Access adds to every request
	// it lets through, and the team's published keys. Null: no Access.
	edge: { settings: Partial<Env>; token: string; certs: object } | null = null;

// --- the Worker, with the demo game loaded

before(async () => {
	({ proxy, env } = await localBindings());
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
	for (let part = 0; part < DEMO_PARTS; part++) await server("/api/demo", { method: "POST", body: { part } });
	// One sign-in for the whole file (the Worker allows ten tries a minute); each test starts with this cookie.
	const signIn = await handle(
		new Request("http://x/api/login", { method: "POST", body: JSON.stringify({ token: "s3cret" }) }),
		env,
	);
	session = (signIn.headers.get("set-cookie") ?? "").split(";")[0];

	// The app as the build makes it, except that preact stays outside the bundle so tests share its one copy.
	mkdirSync(OUT, { recursive: true });
	const bundle = (entry: string, file: string) =>
		build({
			configFile: false,
			logLevel: "silent",
			oxc: { jsx: { runtime: "automatic", importSource: "preact" } },
			// Styles and fonts do nothing in a test DOM.
			plugins: [{ name: "no-styles", enforce: "pre", load: (id) => (id.endsWith(".css") ? "" : null) }],
			build: {
				lib: { entry, formats: ["es"], fileName: () => file },
				outDir: OUT,
				emptyOutDir: false,
				copyPublicDir: false,
				target: "es2022",
				minify: false,
				rolldownOptions: { external: [/^preact/] },
			},
		});
	await bundle("admin/src/main.tsx", "app.mjs");
	await bundle("test/e2e/parts.ts", "parts.mjs");
});
after(async () => {
	await proxy?.dispose();
});

// Straight to the Worker as the admin token holder: for setting things up and for checking what the app did.
// T is the shape of the JSON the test goes on to read.
async function server<T = unknown>(path: string, { method = "GET", body }: { method?: string; body?: unknown } = {}) {
	const res = await handle(
		new Request(`http://x${path}`, {
			method,
			body: body === undefined ? undefined : JSON.stringify(body),
			headers: { authorization: "Bearer s3cret" },
		}),
		env,
	);
	return res.json<T>();
}
const ingest = (key: string, install: string, events: object[], sdk?: string) =>
	handle(
		new Request("http://x/v1/e", {
			method: "POST",
			body: JSON.stringify({
				key,
				install,
				session: `session-${install}`,
				platform: "windows",
				runtime: "browser",
				version: "1.0.0",
				sdk,
				events: events.map((e) => ({ ts: Date.now(), ...e })),
			}),
		}),
		env,
	);

// --- the browser

// What the app reads from globalThis and the test DOM provides.
const GLOBALS = [
	"window",
	"document",
	"location",
	"history",
	"localStorage",
	"sessionStorage",
	"HTMLElement",
	"Element",
	"Node",
	"Event",
	"KeyboardEvent",
	"MouseEvent",
	"MutationObserver",
	"getComputedStyle",
	"matchMedia",
	"devicePixelRatio",
];
const saved: Record<string, PropertyDescriptor | undefined> = {};
const realFetch = globalThis.fetch;

function openBrowser(hash = "#/") {
	win = new Window({ url: `http://x/${hash}` });
	opened = true;
	win.document.body.innerHTML = '<div id="app"></div>';
	for (const k of GLOBALS) {
		saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
		Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: Reflect.get(win, k) });
	}
	Object.defineProperty(globalThis, "navigator", {
		configurable: true,
		writable: true,
		value: {
			clipboard: {
				writeText: async (t: string) => {
					copied = t;
				},
			},
		},
	});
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
	Object.defineProperty(win.HTMLCanvasElement.prototype, "getContext", { value: () => ink });
	// A download link records its file name; any other link is followed as usual.
	// oxlint-disable-next-line typescript/unbound-method -- called below with the link itself as `this`
	const follow = win.HTMLAnchorElement.prototype.click;
	win.HTMLAnchorElement.prototype.click = function (this: PageAnchor) {
		if (this.download) downloads.push(this.download);
		else follow.call(this);
	};
	jar = "";
	requests = [];
	files = [];
	copied = "";
	downloads = [];
	Object.assign(globalThis, {
		addEventListener: win.addEventListener.bind(win),
		removeEventListener: win.removeEventListener.bind(win),
		dispatchEvent: win.dispatchEvent.bind(win),
		// No layout engine: every measured element is 900 wide. Frames do arrive (Preact runs effects after one),
		// so the wind field animates into the void until its page is left.
		ResizeObserver: class {
			cb: (entries: { contentRect: { width: number; height: number } }[]) => void;
			constructor(cb: (entries: { contentRect: { width: number; height: number } }[]) => void) {
				this.cb = cb;
			}
			observe() {
				this.cb([{ contentRect: { width: 900, height: 300 } }]);
			}
			disconnect() {}
		},
		requestAnimationFrame: (cb: (time: number) => void) => setTimeout(() => cb(performance.now()), 2),
		cancelAnimationFrame: (id: NodeJS.Timeout) => clearTimeout(id),
		confirm: () => true,
		// Requests go to the Worker, with the session cookie a browser would keep.
		fetch: async (url: string | URL, init: RequestInit = {}) => {
			const u = new URL(String(url), "http://x");
			// The Worker fetching the Access team's keys.
			if (edge && u.href === `https://${edge.settings.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`)
				return Response.json(edge.certs);
			// The admin's content policy (connect-src 'self') lets the page talk to its own address only.
			if (u.origin !== "http://x") throw new TypeError(`Refused to connect to ${u.origin}`);
			// A static file, served without the Worker's code running: the public demo's canned data.
			if (u.pathname.startsWith("/demo-data/")) {
				files.push(u.pathname);
				return new Response(readFileSync(`public${u.pathname}`));
			}
			const name = `${init.method ?? "GET"} ${u.pathname}${u.search}`;
			// A change is noted once it is made: tests wait for it here, then read what it left on the server.
			const change = name.startsWith("GET ") ? null : name;
			if (!change) requests.push(name);
			const headers = new Headers(init.headers);
			// A browser says how long a text body is.
			if (typeof init.body === "string") headers.set("content-length", String(Buffer.byteLength(init.body)));
			if (jar) headers.set("cookie", jar);
			if (edge) headers.set("cf-access-jwt-assertion", edge.token);
			const answer = handle(
				new Request(`http://x${u.pathname}${u.search}`, { method: init.method, body: init.body, headers }),
				edge ? { ...env, ...edge.settings } : env,
			);
			inFlight.add(answer);
			const res = await answer.finally(() => inFlight.delete(answer));
			if (change) requests.push(change);
			const cookie = res.headers.get("set-cookie");
			if (cookie) jar = cookie.split(";")[0];
			return res;
		},
	});
}
// Where the app is drawn. Preact is typed for a browser's elements and the test DOM has its own types for the
// same thing, so this one place says they are the same.
const appRoot = () => win.document.getElementById("app") as unknown as Element;
afterEach(async () => {
	if (!opened) return;
	// Unmount inside act(): Preact runs effect cleanups (the wind animation, listeners, timers) after the next
	// frame otherwise, and by then the globals they use are gone.
	if (preact) {
		const { act } = await import("preact/test-utils");
		const p = preact;
		act(() => p.render(null, appRoot()));
	}
	// A page asks for more than a test waits for. What is still being answered must finish before the next test, and
	// before the database closes after the last one: a query cut off there fails the whole file.
	while (inFlight.size) await Promise.allSettled(inFlight);
	await new Promise((r) => setTimeout(r, 0));
	await win.happyDOM.close();
	for (const k of GLOBALS) {
		const was = saved[k];
		if (was) Object.defineProperty(globalThis, k, was);
		else Reflect.deleteProperty(globalThis, k);
	}
	Object.assign(globalThis, { fetch: realFetch });
	opened = false;
});

// Collects the files the app offers for download, in place of the browser's own blob addresses. The swap is
// undone when the test ends.
function downloadedFiles(t: TestContext) {
	const blobs: Blob[] = [];
	t.mock.method(URL, "createObjectURL", (b: Blob) => {
		blobs.push(b);
		return "blob:test";
	});
	return blobs;
}

type OpenOptions = {
	signedIn?: boolean;
	shows?: string;
	as?: string;
	/** What the tab's sessionStorage holds already, as after a reload. */
	kept?: Record<string, string>;
};

// Opens the app at a page. Signed in already unless told otherwise; `shows` is what it should start with.
async function open(hash = "#/", { signedIn = true, shows, as, kept = {} }: OpenOptions = {}) {
	openBrowser(hash);
	for (const [key, value] of Object.entries(kept)) win.sessionStorage.setItem(key, value);
	preact = await import("preact");
	if (signedIn) jar = as ?? session;
	n += 1; // a new address each time, so every test gets a fresh copy of the app
	await import(`${pathToFileURL(`${OUT}/app.mjs`).href}?${n}`);
	await until(() => $(shows ?? (signedIn ? ".shell" : ".login")), "the app to start");
}

// --- finding and using what is on screen
// Looking something up never throws: a missing element is null, and null has no text and no children. A test
// that needs the element to be there waits for it with until(), which does throw, saying what it waited for.

type Scope = PageNode | PageDocument | null | undefined;
const $ = (sel: string, root: Scope = win.document) => (root?.querySelector(sel) ?? null) as PageElement | null;
const $$ = (sel: string, root: Scope = win.document) => [...(root?.querySelectorAll(sel) ?? [])] as PageElement[];
const text = (el: Scope = win.document.body) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const tick = (ms = 12) => new Promise((r) => setTimeout(r, ms));
// A page's own after-render work (loading saved values into its form) runs a frame after it appears. A person
// cannot type inside that frame, so a test waits it out before using a form.
const settled = () => tick(60);
async function until<T>(fn: () => T | null | undefined | false, what: string, ms = 15000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		let got: T | null | undefined | false;
		try {
			got = fn();
		} catch {
			got = null;
		}
		if (got) return got;
		if (Date.now() > end) throw new Error(`Timed out waiting for ${what}. On screen: ${text().slice(0, 300)}`);
		await tick();
	}
}
// A button or link by what it says, its title or its accessible name.
const control = (label: string, root: Scope = win.document) =>
	$$("button, a, [role=option]", root).find(
		(b) =>
			text(b) === label ||
			b.title === label ||
			b.getAttribute("aria-label") === label ||
			($("b", b) && text($("b", b)) === label),
	);
const click = async (label: string, root?: Scope) => {
	(await until(() => control(label, root), `"${label}"`)).click();
	await tick();
};
// A value shown once starts hidden: this shows it and reads it.
const revealed = async (what: string, root?: Scope) => {
	await until(() => $(".one-time code", root), what);
	await click("Show", $(".one-time", root));
	return $(".one-time code", root)?.textContent ?? "";
};
const field = (label: string, root: Scope = win.document) =>
	($$("input, textarea, select", root) as PageInput[]).find(
		(i) =>
			i.getAttribute("aria-label") === label ||
			i.placeholder === label ||
			text((i.closest("label") as PageElement | null) ?? i).startsWith(label),
	);
async function type(label: string, value: string, root?: Scope) {
	const el = await until(() => field(label, root), `the field "${label}"`);
	el.value = value;
	el.dispatchEvent(
		new win.Event(el.tagName === "SELECT" || el.type === "date" ? "change" : "input", { bubbles: true }),
	);
	await tick();
}
const widget = (title: string) => $$("section.cell").find((s) => text($("h3", s)) === title);
const loaded = (title: string) =>
	until(() => {
		const w = widget(title);
		return w && !$(".empty:empty", w) && ($("svg, table, .empty", $(".wbody", w)) ? w : null);
	}, `the widget "${title}"`);
const lastRequest = (part: string) => requests.filter((r) => r.includes(part)).at(-1) ?? "";

// --- signing in

test("a wrong token shows why; the right one opens the games list; signing out returns to sign-in", async (t) => {
	// Signing out ends every admin-token session issued before it, the file's shared one too: the next tests get a new
	// one, made after the sign-out, even if this test fails part way.
	t.after(async () => {
		await new Promise((resolve) => setTimeout(resolve, 5));
		const again = await handle(
			new Request("http://x/api/login", { method: "POST", body: JSON.stringify({ token: "s3cret" }) }),
			env,
		);
		session = (again.headers.get("set-cookie") ?? "").split(";")[0];
	});
	await open("#/", { signedIn: false });
	await click("Use the admin token instead");
	assert.match(text(), /Sign in with the admin token/);
	await type("Admin token", "guess");
	await click("Sign in");
	await until(() => /doesn't match this deployment's ADMIN_TOKEN/.test(text($(".err"))), "the refusal");
	await type("Admin token", "s3cret");
	await click("Sign in");
	await until(() => $(".shell"), "the app");
	assert.match(text($(".head")), /Your games/);
	assert.match(jar, /^__Host-mw_session=\d+\.[0-9a-f]{64}$/, "the session cookie is set");
	win.sessionStorage.setItem("mw_agent:demo", JSON.stringify([{ role: "user", text: "Where do players quit?" }]));
	await click("Sign out");
	// The app reloads the page after signing out; here that is a fresh start with the cleared cookie.
	await until(() => lastRequest("POST /api/logout"), "the sign-out call");
	// The answer, which clears the cookie, comes once the server has ended the session.
	await until(() => jar === "__Host-mw_session=", "the cleared cookie");
	// The next person at this browser doesn't see the agent conversation (it can quote the game's numbers).
	await until(() => win.sessionStorage.length === 0, "the agent history to be forgotten");
});

/** Puts Cloudflare Access in front of the app, letting `email` through, until the test ends. */
async function behindAccess(t: TestContext, email: string) {
	const enc = new TextEncoder();
	const b64url = (bytes: Uint8Array) =>
		btoa(String.fromCharCode(...bytes))
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
	const part = (value: unknown) => b64url(enc.encode(JSON.stringify(value)));
	const pair = (await crypto.subtle.generateKey(
		{ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
	const domain = `e2e${++n}.cloudflareaccess.com`;
	const body = `${part({ alg: "RS256", kid: "k1" })}.${part({
		aud: ["e2e-aud"],
		iss: `https://${domain}`,
		email,
		exp: Math.floor(Date.now() / 1000) + 600,
	})}`;
	const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, enc.encode(body)));
	edge = {
		settings: { ACCESS_TEAM_DOMAIN: domain, ACCESS_AUD: "e2e-aud" },
		token: `${body}.${b64url(sig)}`,
		certs: { keys: [{ ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" }] },
	};
	t.after(() => {
		edge = null;
	});
}

test("behind Cloudflare Access: no password, members are added without links, and sign-out goes through Access", async (t) => {
	// No one is a member yet (no test before this one adds any): getting through Access makes no one an owner, and the
	// page shows the command that adds the first, with the admin token.
	await behindAccess(t, "first@example.com");
	await open("#/", { signedIn: false });
	await until(() => /No one is a member yet: add yourself as the owner once/.test(text()), "the first-owner note");
	assert.match(text($("pre, code")), /curl http:\/\/x\/api\/users/);
	assert.match(text($("pre, code")), /"email":"first@example\.com".*"role":"owner"/);
	// A member, so the sign-in page has no first-owner command to show.
	await server("/api/users", {
		method: "POST",
		body: { email: "access-owner@example.com", name: "Access owner", role: "owner", games: "*" },
	});
	// Someone Access lets through who isn't a member is told so, with nothing to type.
	await behindAccess(t, "stranger@example.com");
	await open("#/", { signedIn: false });
	await until(() => /signed you in as stranger@example\.com, but that address isn't a member/.test(text()), "why");
	assert.equal(field("Password"), undefined);
	assert.ok(control("Sign in as someone else"));

	// A member is signed in by Access alone.
	await behindAccess(t, "access-owner@example.com");
	await open("#/team", { signedIn: false, shows: ".shell" });
	await until(() => /Invite a member/.test(text()), "the Team page");
	assert.equal(control("Reset link"), undefined, "no passwords to reset");
	await type("Email", "access-new@example.com");
	await type("Name", "Access new");
	await click("Invite member");
	await until(
		() => /Access new is a member\. They sign in through Cloudflare Access as access-new@example\.com/.test(text()),
		"the note",
	);
	assert.equal($(".one-time"), null, "no invite link");

	let left = "";
	Object.defineProperty(win.location, "assign", { configurable: true, value: (to: string) => (left = to) });
	await click("Sign out");
	await until(() => left === "/cdn-cgi/access/logout", "Access's own sign-out");
});

test("a session that ends while the app is open sends the user back to sign-in", async () => {
	await open("#/g/demo/overview");
	await loaded("Daily players");
	jar = "";
	await click("7 days");
	await until(() => $(".login"), "the sign-in form");
});

// --- accounts, team, tokens and audit

async function check(label: string, value: boolean, root?: Scope) {
	const el = await until(() => field(label, root), `the checkbox "${label}"`);
	el.checked = value;
	el.dispatchEvent(new win.Event("change", { bubbles: true }));
	await tick();
}

const password = "twelve-characters-or-more";

test("an owner invites an editor limited to one game, who signs in and sees only that game", async (t) => {
	const other = await server<Created>("/api/games", { method: "POST", body: { name: "Private game" } });
	t.after(async () => {
		await server(`/api/games/${other.id}`, { method: "DELETE", body: { confirm: other.name } });
	});
	await open("#/team");
	await type("Email", "limited@example.com");
	await type("Name", "Limited editor");
	await type("Role", "editor");
	await check("All games", false);
	await check("Paper Kites (demo)", true);
	await click("Invite member");
	const link = await revealed("the invite link");
	assert.match(text($(".one-time")), /Send this link to Limited editor. It works for 7 days./);
	jar = "";
	location.hash = new URL(link).hash;
	await until(() => control("Set password"), "the password form");
	assert.match(text(), /12 characters or more/);
	await type("Password", password);
	await click("Set password");
	await until(() => location.hash === "#/" && $(".shell"), "signed in at the games list");
	await until(() => $$(".portfolio tbody tr").length === 1, "only the allowed game");
	assert.match(text($(".portfolio tbody tr")), /Paper Kites/);
	assert.ok(!text().includes("Private game"));
	assert.match(text($(".account")), /Limited editor.*editor/);
});

test("a viewer sees no Config, A/B tests, Data, Team or Audit in the navigation", async () => {
	const { link } = await server<{ link: string }>("/api/users", {
		method: "POST",
		body: { email: "viewer@example.com", name: "Reader", role: "viewer", games: ["demo"] },
	});
	await open(new URL(link).hash, { signedIn: false, shows: ".login" });
	await type("Password", password);
	await click("Set password");
	await until(() => location.hash === "#/" && $(".shell"), "signed in at the games list");
	location.hash = "#/g/demo/overview";
	await loaded("Daily players");
	for (const label of ["Remote config", "A/B tests", "Alerts", "Reports", "Data", "Team", "Audit", "Settings"])
		assert.equal(control(label, $(".side")), undefined, label);
	assert.ok(control("Tokens", $(".side")));
	location.hash = "#/g/demo/setup";
	await until(() => /Set up/.test(text($(".head"))), "setup");
	assert.equal(control("Rename"), undefined);
	assert.equal(control("Delete game"), undefined);
	win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
	const palette = await until(() => $(".palette"), "the command palette");
	const offered = $$("[role=option]", palette).map(text);
	for (const label of ["Remote config", "A/B tests", "Data", "Team", "Audit"])
		assert.ok(!offered.some((option) => option.startsWith(label)), label);
	assert.ok(offered.includes("Set up the SDKGame"));
	await type("Go to a dashboard, a game, a metric…", "Tokens", palette);
	await until(() => $$("[role=option]", palette).some((option) => text(option) === "TokensPage"), "Tokens command");
});

test("a token is shown once and listed afterwards by name only", async () => {
	await open("#/tokens");
	await type("Name", "Build server");
	await click("Create token");
	assert.match(await until(() => $(".one-time code")?.textContent, "the token"), /^•+$/, "hidden at first");
	assert.match(text($(".one-time")), /Copy it now: it won't be shown again./);
	await click("Copy", $(".one-time"));
	const secret = copied;
	assert.match(secret, /^mw_/, "copied without showing it");
	await until(() => control("Copied", $(".one-time")), "the button says so");
	assert.ok(!win.document.body.innerHTML.includes(secret));
	assert.equal(await revealed("the token"), secret);
	await click("Hide", $(".one-time"));
	assert.ok(!win.document.body.innerHTML.includes(secret), "hidden again");
	location.hash = "#/";
	await until(() => /Your games/.test(text($(".head"))), "games");
	location.hash = "#/tokens";
	await until(() => /Build server/.test(text($(".token-list"))), "the token by name");
	assert.ok(!text().includes(secret));
	assert.ok($(".token-list .row > .btn"), "Revoke sits in a row, or the card's grid stretches it");
	await click("Revoke", $(".token-list"));
	await click("Cancel", $(".token-list"));
	assert.equal(lastRequest("DELETE /api/tokens/"), "");
	await click("Revoke", $(".token-list"));
	await click("Confirm revoke", $(".token-list"));
	await until(() => /Revoked/.test(text($(".token-list"))), "revoked token");
});

// An OpenAI-compatible provider in AI_BASE_URL: the AI card names it by its origin, never its path or key.
test("the AI card names the provider when AI_BASE_URL is set", async (t) => {
	Object.assign(env, { AI_BASE_URL: "https://llm.example/v1" });
	t.after(() => Object.assign(env, { AI_BASE_URL: "" }));
	await open("#/settings");
	const card = () => $$("section.panel").find((s) => text($("h2", s)) === "AI");
	await until(() => /provider at https:\/\/llm\.example \(the AI_BASE_URL var\)/.test(text(card())), "the provider");
	assert.doesNotMatch(text(card()), /\/v1/);
	assert.match(text(card()), /a Workers AI model your provider won't know/);
});

test("a nearly full database says so on every page, and Settings says what to do", async (t) => {
	const real = env.DB;
	let bytes = 120e6;
	const DB = new Proxy(real, {
		get(target, key) {
			if (key === "prepare")
				return (sql: string) =>
					sql === "SELECT 1"
						? { all: async () => ({ results: [], meta: { size_after: bytes } }) }
						: target.prepare(sql);
			const value: unknown = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	Object.assign(env, { DB });
	t.after(() => Object.assign(env, { DB: real }));
	const card = () => $$("section.panel").find((s) => text($("h2", s)) === "Database");
	await open("#/settings");
	await until(() => /It holds 120 MB/.test(text(card())), "the size");
	assert.equal($(".err", card()), null, "far from full");
	bytes = 431e6;
	await open("#/");
	await until(() => /The database holds 431 MB, and on Workers Free it stops at 500 MB/.test(text()), "the notice");
	await open("#/settings");
	await until(() => /more than 80% of the 500 MB Workers Free allows/.test(text(card())), "the warning");
	assert.doesNotMatch(text(), /See what to do/, "the card says it here");
});

// --- settings: email and channels

test("configure From, send a test, see it worked", async (t) => {
	const sent: EmailMessageBuilder[] = [];
	const binding: SendEmail = {
		send: async (m: EmailMessage | EmailMessageBuilder): Promise<EmailSendResult> => {
			if ("subject" in m) sent.push(m);
			return { messageId: "m" };
		},
	};
	await open("#/settings");
	const email = () => $$("section.panel").find((s) => text($("h2", s)) === "Email");
	await until(() => /no Email Service binding/.test(text(email())), "the missing binding");
	assert.match(text(email()), /"send_email": \[\{ "name": "EMAIL" \}\]/);
	await until(
		() =>
			$$("section.panel").some(
				(s) => text($("h2", s)) === "AI" && /Workers AI is not connected/.test(text(s)) && control("Save limits", s),
			),
		"the AI card",
	);
	// The Data card sets up the daily export: off until a bucket is chosen, R2 offered only with its binding.
	const data = () => $$("section.panel").find((s) => text($("h2", s)) === "Data");
	await until(() => /Export to/.test(text(data())), "the export settings");
	assert.match(text(data()), /02:00 UTC/);
	assert.match(text(data()), /R2 bucket of this account \(EXPORTS binding\): not set up/);
	Object.assign(env, { EMAIL: binding });
	t.after(async () => {
		Reflect.deleteProperty(env, "EMAIL");
		await server("/api/settings/email", { method: "PUT", body: { from: null } });
	});
	location.hash = "#/";
	await until(() => /Your games/.test(text($(".head"))), "games");
	await click("Settings", $(".side"));
	await until(() => /Choose the address mail comes from/.test(text(email())), "the binding found");
	await settled();
	await type("From", "alerts@game.example", email());
	await click("Save", email());
	await until(() => /Ready: mail goes out from alerts@game\.example/.test(text(email())), "mail ready");
	await type("Send a test to", "me@example.com", email());
	await click("Send test", email());
	await until(() => /Sent to me@example\.com/.test(text(email())), "the test sent");
	assert.equal(sent.length, 1);
	assert.deepEqual(sent[0].to, ["me@example.com"]);
	assert.equal(sent[0].from, "alerts@game.example");
});

test("the Data card says plainly what the export's last run did: every game's files, and which game failed", async (t) => {
	const record = (error: string | null) =>
		env.DB.prepare(
			"INSERT INTO settings (key, value) VALUES ('export:last', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
		)
			.bind(JSON.stringify({ at: now, day: "2031-04-01", game: "demo", files: 7, error, fix: null }))
			.run();
	t.after(() => env.DB.prepare("DELETE FROM settings WHERE key = 'export:last'").run());
	await record("the bucket went away");
	await open("#/settings");
	const data = () => $$("section.panel").find((s) => text($("h2", s)) === "Data");
	await until(() => /failed/.test(text(data())), "the failed run");
	const demo = (await server<Game>("/api/games/demo")).name.replace(/[()]/g, "\\$&");
	assert.match(text(data()), new RegExp(`The export of ${demo} for 2031-04-01 failed: the bucket went away`));
	assert.match(text(data()), /7 files written for 2031-04-01, counting every game's/);
	// How long events are kept is each game's own setting, on its Setup page.
	assert.doesNotMatch(text(data()), /later update/);
	assert.match(text(data()), /How long a game's events are kept is set on its Setup page/);
	await record(null);
	location.hash = "#/";
	await until(() => /Your games/.test(text($(".head"))), "games");
	await click("Settings", $(".side"));
	await until(() => /counting every game's/.test(text(data())), "the good run");
	assert.doesNotMatch(text(data()), /failed/);
});

test("a channel is added with its secret shown once, tested, and deleted", async () => {
	await open("#/settings");
	const card = () => $$("section.panel").find((s) => text($("h2", s)) === "Channels");
	await until(() => card() && /No channels yet/.test(text(card())), "the empty channel list");
	await type("Name", "Ops hook", card());
	await type("Kind", "webhook", card());
	await type("Address", "https://hooks.example.com/maywind", card());
	await click("Add channel", card());
	const secret = await revealed("the signing secret", card());
	assert.match(secret, /^[0-9a-f]{64}$/);
	assert.match(text($(".one-time", card())), /won't be shown again/);
	await click("Dismiss", card());
	await until(() => /Ops hook/.test(text($(".channel-list", card()))), "the channel listed");
	assert.ok(!text().includes(secret));
	// The test DOM lets the page reach its own address only, so the Worker's call to the hook fails: the failure shows.
	await click("Test", $(".channel-list", card()));
	await until(() => /Couldn't reach/.test(text($(".channel-list", card()))), "the failed test");
	await click("Delete", $(".channel-list", card()));
	await click("Confirm delete", $(".channel-list", card()));
	await until(() => /No channels yet/.test(text(card())), "the channel gone");
	assert.ok(lastRequest("DELETE /api/channels/"));
});

test("the status page is made public, and a note is added, resolved and deleted", async (t) => {
	t.after(async () => {
		await server("/api/settings/status_page", { method: "PUT", body: { public: false } });
	});
	await open("#/settings");
	const card = () => $$("section.panel").find((s) => text($("h2", s)) === "Status page");
	await until(() => card() && /Not public/.test(text(card())), "the page not public");
	await settled();
	await check("Make the status page public", true, card());
	await until(() => /Public at/.test(text(card())), "the address shown");
	assert.match(text(card()), /\/status\//);
	assert.equal(lastRequest("PUT /api/settings/status_page"), "PUT /api/settings/status_page");
	await type("Title", "Slow intake", card());
	await type("What happened", "Events arrive late.", card());
	await click("Add note", card());
	await until(() => /Open since/.test(text($(".channel-list", card()))), "the note listed");
	await click("Resolve", $(".channel-list", card()));
	await until(() => /Resolved/.test(text($(".channel-list", card()))), "the note resolved");
	await click("Delete", $(".channel-list", card()));
	await click("Confirm delete", $(".channel-list", card()));
	await until(() => /No notes yet/.test(text(card())), "the note gone");
	assert.ok(lastRequest("DELETE /api/status/notes/"));
});

test("a reporting currency is chosen in Settings, and the Portfolio's Total adds revenue up in it", async (t) => {
	// A rate for yesterday, as the fx job stores them; the ECB itself (asked once, when the currency is first set) is
	// faked below.
	const yesterday = addDays(today, -1);
	await env.DB.prepare("INSERT INTO fx_rates (day, currency, per_eur) VALUES (?1, 'USD', 1.25), (?1, 'GBP', 0.8)")
		.bind(yesterday)
		.run();
	const made: Created[] = [];
	for (const [name, currency, value] of [
		["Paid in dollars", "USD", 2.5],
		["Paid in euros", "EUR", 4],
	] as const) {
		const game = await server<Created>("/api/games", { method: "POST", body: { name } });
		made.push(game);
		await ingest(game.key, `install-rate-${currency}`, [
			{ type: "session_start" },
			{ type: "business", name: "pack", value, currency },
		]);
	}
	t.after(async () => {
		await server("/api/settings/currency", { method: "PUT", body: { currency: null } });
		await env.DB.prepare("DELETE FROM fx_rates").run();
		await env.DB.prepare("DELETE FROM settings WHERE key = 'fx.history'").run();
		for (const g of made) await server(`/api/games/${g.id}`, { method: "DELETE", body: { confirm: g.name } });
	});
	const revenueTotal = () => {
		const heads = $$(".portfolio thead th").map((th) => text(th));
		const cell = $$(".portfolio tfoot td")[heads.indexOf("Revenue")];
		return $$("div", cell).map((d) => text(d));
	};
	await open("#/");
	await until(() => made.every((g) => text($(".portfolio")).includes(g.name)) && $(".portfolio tfoot"), "the rows");
	await until(() => revenueTotal().length >= 2, "a total for each currency");
	assert.ok(revenueTotal().some((v) => v.includes("€")) && revenueTotal().some((v) => v.includes("$")));

	location.hash = "#/settings";
	const card = () => $$("section.panel").find((s) => text($("h2", s)) === "Reporting currency");
	await until(() => card() && /never added across currencies/.test(text(card())), "the card, unset");
	await settled();
	// The Worker's own request to the ECB is answered here; the page's requests still go to the Worker.
	const page = globalThis.fetch;
	const history = readFileSync("test/fixtures/ecb-hist-90d.xml", "utf8");
	Object.assign(globalThis, {
		fetch: async (url: string | URL, init?: RequestInit) =>
			String(url).startsWith("https://www.ecb.europa.eu/") ? new Response(history) : page(url, init),
	});
	await type("Reporting currency", "EUR", card());
	await until(() => /Revenue is shown in EUR/.test(text(card())), "the currency saved");
	assert.equal(lastRequest("PUT /api/settings/currency"), "PUT /api/settings/currency");
	assert.match(text(card()), /Rates up to \d{4}-\d{2}-\d{2}/);

	location.hash = "#/";
	await until(() => made.every((g) => text($(".portfolio")).includes(g.name)) && $(".portfolio tfoot"), "the rows");
	await until(() => revenueTotal().length === 1, "one total");
	assert.match(revenueTotal()[0], /€/);
	const row = $$(".portfolio tbody tr").find((r) => text(r).includes("Paid in dollars"));
	assert.match(text(row), new RegExp(fmt(2, "money", "EUR").replace(".", "\\.")), "2.50 USD at 1.25");
});

test("the Overview says what revenue left out of the period before, beside the period's own note", async (t) => {
	await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('currency', 'EUR')").run();
	const game = await server<Created>("/api/games", { method: "POST", body: { name: "Left out before" } });
	t.after(async () => {
		await env.DB.prepare("DELETE FROM settings WHERE key = 'currency'").run();
		await server(`/api/games/${game.id}`, { method: "DELETE", body: { confirm: game.name } });
	});
	// A purchase in a currency the ECB doesn't publish, 40 days ago: in the period before the Overview's 30 days.
	const ts = now - 40 * 86_400_000;
	const day = new Date(ts).toISOString().slice(0, 10);
	await append(env.DB, game.id, [
		{ ...sent("left-out-before", "business", "pack"), value: 500, currency: "ARS", ts, day },
		{ ...sent("left-out-before", "session_start", "start"), ts, day },
	]);
	await open(`#/g/${game.id}/overview`);
	const notes = () => $$("[role=note]").map(text).join(" ");
	await until(() => /The period before/.test(notes()), "the period before's note");
	assert.match(notes(), /The period before \(\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}\): Left out: purchases in ARS/);
});

// --- alerts

test("an alert is added with only its kind's fields, checked now, edited, muted and deleted", async () => {
	const hook = await server<{ id: string }>("/api/channels", {
		method: "POST",
		body: { name: "Alerts hook", kind: "webhook", target: "https://hooks.example.com/alerts" },
	});
	await open("#/g/demo/overview");
	await click("Alerts", $(".side"));
	const list = () => $(".alert-list");
	await until(() => /No alerts yet/.test(text(list())), "the empty list");
	await settled();
	// A threshold asks for a metric, a window, a direction and a number; a quiet game for hours only.
	await type("Kind", "threshold");
	for (const label of ["Metric", "Window", "Fires when", "Value"]) assert.ok(field(label), label);
	assert.equal(field("Hours without events"), undefined);
	await type("Kind", "quiet");
	assert.equal(field("Metric"), undefined);
	await type("Name", "Demo gone quiet");
	await type("Hours without events", "6");
	(await until(() => field("Alerts hook"), "the channel to pick")).click();
	await tick();
	await click("Add alert");
	await until(() => /Demo gone quiet/.test(text(list())), "the alert listed");
	assert.match(text(list()), /OK/);
	assert.match(text(list()), /Alerts hook/);
	await click("Check now", list());
	await until(() => /The last event arrived|No events for/.test(text(list())), "what the check saw");
	await click("Edit", list());
	await settled();
	await type("Name", "Demo very quiet");
	await click("Save alert");
	await until(() => /Demo very quiet/.test(text(list())), "the alert renamed");
	await click("Mute for 24 h", list());
	await until(() => /Muted until/.test(text(list())), "muted");
	await click("Unmute", list());
	await until(() => control("Mute for 24 h", list()), "unmuted");
	await click("Delete", list());
	await click("Confirm delete", list());
	await until(() => /No alerts yet/.test(text(list())), "the alert gone");
	assert.ok(lastRequest("DELETE /api/games/demo/alerts/"));
	await server(`/api/channels/${hook.id}`, { method: "DELETE" });
});

// --- raw data out

type EventPage = { events: RawEvent[]; next: string | null };
// What the Worker has for a range, page by page, as the admin token holder: what a download must hold.
async function eventsOf(game: string, from: string, to: string, types = "") {
	const all: RawEvent[] = [];
	let after = "0";
	for (;;) {
		const page = await server<EventPage>(
			`/api/games/${game}/events?from=${from}&to=${to}&types=${types}&limit=10000&after=${after}`,
		);
		all.push(...page.events);
		if (page.next === null) return all;
		after = page.next;
	}
}

test("the Data page downloads a range of events as CSV, page by page, when the browser has no save picker", async (t) => {
	const day = addDays(today, -1);
	// An error message is free text, so it can start like a formula.
	const sent = await ingest("pk_demo", "data-csv-install", [
		{ type: "error", name: "=HYPERLINK(1)", ts: Date.parse(`${day}T10:00:00Z`) },
	]);
	assert.ok(sent.ok, `${sent.status}`);
	const blobs = downloadedFiles(t);
	await open("#/g/demo/overview");
	await click("Data", $(".side"));
	await until(() => field("From"), "the form");
	await settled();
	await type("From", day);
	await type("To", day);
	await click("Download");
	await until(() => /Saved/.test(text($("[role=status]"))), "the download to finish");
	assert.deepEqual(downloads, [`demo-events-${day}-to-${day}.csv`]);
	const lines = (await blobs[0].text()).split("\r\n");
	assert.equal(
		lines[0],
		"install,session,platform,runtime,version,country,type,name,status,value,item,currency,fields,detail,ts,day",
	);
	const expected = await eventsOf("demo", day, day);
	assert.ok(expected.length > 0);
	assert.equal(lines.length, expected.length + 2, "a header, a line per event and the last line's end");
	assert.ok(
		lines.some((l) => l.includes("'=HYPERLINK(1)")),
		"a formula is neutralised",
	);
	assert.match(text($("[role=status]")), new RegExp(`Saved ${expected.length.toLocaleString()} events`));
	const asked = requests.filter((r) => r.startsWith(`GET /api/games/demo/events?from=${day}&to=${day}&limit=2000`));
	assert.ok(asked.length > 1, `${asked.length} pages`);
	assert.ok(!asked[0].includes("after="), "the first page starts at the range");
	assert.ok(
		asked.slice(1).every((r) => /&after=[\w-]{30,}$/.test(r)),
		"each next page from the last one's next",
	);
});

test("the Data page writes NDJSON of the chosen types through the save picker, and Cancel stops a download", async () => {
	const day = addDays(today, -2);
	await open("#/g/demo/data");
	await until(() => field("From"), "the form");
	await settled();
	// A save picker whose file takes what is written, and can be held mid-write.
	let hold: Promise<void> | null = null;
	let release = () => {};
	const file = { name: "", chunks: [] as string[], closed: false, aborted: false };
	Object.assign(win, {
		showSaveFilePicker: async (o: { suggestedName: string }) => {
			file.name = o.suggestedName;
			return {
				createWritable: async () => ({
					write: async (chunk: string) => {
						file.chunks.push(chunk);
						if (hold) await hold;
					},
					close: async () => {
						file.closed = true;
					},
					abort: async () => {
						file.aborted = true;
					},
				}),
			};
		},
	});
	await type("From", day);
	await type("To", day);
	await type("Format", "ndjson");
	for (const kind of ["session_start", "session_end", "progress", "design", "business", "resource", "ad", "perf"])
		(await until(() => field(kind), kind)).click();
	await tick();
	assert.ok(field("error")?.checked, "only errors left");

	hold = new Promise((r) => {
		release = r;
	});
	await click("Download");
	await until(() => file.chunks.length, "the first page written");
	await click("Cancel");
	release();
	await until(() => /Cancelled/.test(text($("[role=status]"))), "the download cancelled");
	assert.deepEqual([file.aborted, file.closed], [true, false]);

	hold = null;
	file.chunks = [];
	file.aborted = false;
	await click("Download");
	await until(() => /Saved/.test(text($("[role=status]"))), "the download to finish");
	assert.equal(file.name, `demo-events-${day}-to-${day}.ndjson`);
	assert.deepEqual([file.aborted, file.closed], [false, true]);
	const rows = file.chunks
		.join("")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as RawEvent);
	const expected = await eventsOf("demo", day, day, "error");
	assert.ok(expected.length > 0);
	assert.deepEqual(rows, expected);
	assert.ok(lastRequest(`GET /api/games/demo/events?from=${day}&to=${day}&types=error&limit=2000`));
});

// --- reports

test("a report is added with its schedule, previewed in a sandboxed frame, sent now, edited and deleted", async () => {
	const hook = await server<{ id: string }>("/api/channels", {
		method: "POST",
		body: { name: "Reports hook", kind: "webhook", target: "https://hooks.example.com/reports" },
	});
	await open("#/g/demo/overview");
	await click("Reports", $(".side"));
	const list = () => $(".report-list");
	await until(() => /No reports yet/.test(text(list())), "the empty list");
	await settled();
	// A week asks for its day, a month for its date, a day for neither.
	const options = (label: string) => ($$("option", field(label)) as PageElement[]).length;
	await type("Every", "month");
	assert.equal(options("On day"), 28);
	await type("Every", "day");
	assert.equal(field("On"), undefined);
	await type("Every", "week");
	assert.equal(options("On"), 7);
	await type("On", "1");
	await type("At (UTC)", "8");
	await type("Name", "Demo weekly");
	(await until(() => field("Reports hook"), "the channel to pick")).click();
	(await until(() => field("New errors and resolved ones that came back"), "the errors box")).click();
	await tick();
	await click("Add report");
	await until(() => /Demo weekly/.test(text(list())), "the report listed");
	assert.match(text(list()), /Every Monday at 08:00 UTC/);
	assert.match(text(list()), /Reports hook/);
	const [made] = (
		await server<{ reports: { schedule: unknown; content: Record<string, unknown> }[] }>("/api/games/demo/reports")
	).reports;
	assert.deepEqual(made.schedule, { every: "week", hour: 8, weekday: 1 });
	assert.deepEqual(made.content, { summary: true, findings: true, experiments: false, errors: true });

	await click("Preview", list());
	const frame = await until(() => $("iframe.report-preview", list()), "the preview");
	// Nothing in the email runs: an empty sandbox, and the HTML given as srcdoc rather than loaded from anywhere.
	assert.equal(frame.getAttribute("sandbox"), "");
	assert.equal(frame.getAttribute("src"), null);
	const html = (frame as PageElement & { srcdoc: string }).srcdoc || frame.getAttribute("srcdoc") || "";
	assert.match(html, /^<!doctype html>/);
	assert.match(html, /Demo weekly/);
	assert.doesNotMatch(html, /<script/i);
	assert.match(text(list()), /Subject: Demo weekly: Paper Kites/);
	await click("Hide preview", list());
	assert.equal($("iframe.report-preview", list()), null);

	// The test DOM lets the Worker reach no hook: the failed delivery shows, with where to look.
	await click("Send now", list());
	await until(() => /1 of 1 channels failed/.test(text(list())), "what sending did");
	await until(() => /Last sent/.test(text(list())), "the send recorded");

	await click("Edit", list());
	await settled();
	await type("Name", "Demo Mondays");
	await click("Save report");
	await until(() => /Demo Mondays/.test(text(list())), "the report renamed");
	await click("Delete", list());
	await click("Confirm delete", list());
	await until(() => /No reports yet/.test(text(list())), "the report gone");
	assert.ok(lastRequest("DELETE /api/games/demo/reports/"));
	await server(`/api/channels/${hook.id}`, { method: "DELETE" });
});

test("portfolio reports open from the Portfolio page and hold only figures and findings", async () => {
	await open("#/");
	await click("Portfolio reports");
	await until(() => /Portfolio reports/.test(text($("h1"))), "the page");
	await until(() => /No reports yet/.test(text($(".report-list"))), "the empty list");
	assert.ok(field("Findings"));
	assert.equal(field("Running experiments and their verdicts"), undefined);
	assert.equal(field("Segment"), undefined);
	await type("Name", "Every game, weekly");
	await click("Add report");
	await until(() => /Every game, weekly/.test(text($(".report-list"))), "the report listed");
	const listed = await server<{ reports: { id: string; content: Record<string, unknown> }[] }>("/api/reports");
	assert.deepEqual(listed.reports[0].content, { summary: true, findings: true, experiments: false, errors: false });
	await server(`/api/reports/${listed.reports[0].id}`, { method: "DELETE" });
});

test("signing in with email and password opens the account", async () => {
	const { link } = await server<{ link: string }>("/api/users", {
		method: "POST",
		body: { email: "login@example.com", name: "Email member", role: "editor", games: ["demo"] },
	});
	await server(`/api/invites/${new URL(link).hash.split("/").at(-1)}`, { method: "POST", body: { password } });
	await open("#/", { signedIn: false });
	await type("Email", "login@example.com");
	await type("Password", password);
	await click("Sign in");
	await until(() => /Email member/.test(text($(".account"))), "the signed-in account");
});

test("a member changes their password; the admin token, which has none, is not offered it", async () => {
	await open("#/");
	assert.equal($('a[href="#/password"]'), null);
	const { link } = await server<{ link: string }>("/api/users", {
		method: "POST",
		body: { email: "changes@example.com", name: "Changes", role: "viewer", games: ["demo"] },
	});
	await open(new URL(link).hash, { signedIn: false, shows: ".login" });
	await type("Password", password);
	await click("Set password");
	await until(() => $('a[href="#/password"]'), "the Password link");
	location.hash = "#/password";
	await until(() => control("Change password"), "the form");
	await type("Current password", "not my password");
	await type("New password, 12 characters or more", "a different password");
	await click("Change password");
	await until(() => /isn't your current password/.test(text($("[role=alert]"))), "why it was refused");
	await type("Current password", password);
	await click("Change password");
	await until(() => /Password changed/.test(text()), "that it changed");
	assert.ok($(".shell"), "still signed in");
});

test("the audit page lists a config publish", async () => {
	// Invited but never signed in, so nothing in the log is theirs.
	const quiet = await server<{ id: string }>("/api/users", {
		method: "POST",
		body: { email: `quiet-${Date.now()}@example.com`, name: "Quiet viewer", role: "viewer", games: ["demo"] },
	});
	await server("/api/games/demo/config", { method: "PUT", body: { values: { speed: 2 }, note: "Audit screen test" } });
	await open("#/audit");
	await until(
		() => /config.publish.*Paper Kites/.test(text($(".audit-list"))),
		"the published config and its game name",
	);
	const row = $$(".audit-list article").find((el) => text(el).includes("config.publish"));
	assert.match(text(row), /Admin token \(deployment\).*config.publish.*Paper Kites/);
	$("summary", row)?.click();
	assert.match(text($("pre", row)), /Audit screen test/);
	await type("Actor", quiet.id);
	await click("Filter");
	await until(() => /No audit entries/.test(text($(".audit-list"))), "filtered empty state");
});

// A member created by the admin token, who has set a password and signed in: returns their session cookie.
let members = 0;
async function member(role: string, games: string[] | "*", name = `Member ${++members}`) {
	const email = `member${members}-${Date.now()}@example.com`;
	const made = await server<{ id: string; link: string }>("/api/users", {
		method: "POST",
		body: { email, name, role, games },
	});
	await server(`/api/invites/${new URL(made.link).hash.split("/").at(-1)}`, { method: "POST", body: { password } });
	const res = await handle(
		// An address of its own: on a fast machine these tests sign in more than 10 times a minute, the limit per address.
		new Request("http://x/api/login", {
			method: "POST",
			headers: { "x-forwarded-for": `198.51.100.${members}` },
			body: JSON.stringify({ email, password }),
		}),
		env,
	);
	return { id: made.id, name, email, link: made.link, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] };
}

test("the audit page names a member, and the Actor select filters by them", async () => {
	const editor = await member("editor", ["demo"], "Config editor");
	const publish = await handle(
		new Request("http://x/api/games/demo/config", {
			method: "PUT",
			headers: { cookie: editor.cookie },
			body: JSON.stringify({ values: { speed: 3 }, note: "Named actor" }),
		}),
		env,
	);
	assert.equal(publish.status, 200);
	await open("#/audit");
	const row = await until(
		() => $$(".audit-list article").find((el) => /· Config editor .* · config.publish · Paper Kites/.test(text(el))),
		"a row by the member",
	);
	// The email beside the name: a member picks their own name, not their email.
	assert.ok(text(row).includes(`Config editor <${editor.email}>`), text(row));
	assert.ok(!text(row).includes(editor.id));
	await type("Actor", editor.id);
	await click("Filter");
	await until(() => lastRequest("/api/audit?").includes(`actor=${editor.id}`), "the filtered request");
	await until(() => {
		const rows = $$(".audit-list article");
		return rows.length > 0 && rows.every((r) => text(r).includes("Config editor"));
	}, "only that member's rows");
});

test("an admin limited to one game is not offered a new game", async () => {
	const limited = await member("admin", ["demo"]);
	await open("#/", { as: limited.cookie });
	await until(() => $$(".portfolio tbody tr").length === 1, "the one game");
	assert.ok(!text().includes("Add a game"));
	assert.equal(control("Add game"), undefined);
});

test("an admin sees an owner's row read-only", async () => {
	await member("owner", "*", "The owner");
	const admin = await member("admin", "*", "The admin");
	await open("#/team", { as: admin.cookie });
	const row = await until(() => $$("article").find((a) => text($("h2", a)) === "The owner"), "the owner's row");
	assert.match(text(row), /owner · All games/);
	assert.equal(control("Save access", row), undefined);
	assert.equal(control("Disable", row), undefined);
	assert.equal(control("Reset link", row), undefined);
	assert.equal($("select", row), null);
	const mine = $$("article").find((a) => text($("h2", a)) === "The admin (you)");
	assert.ok(mine, "your own row says so");
	assert.equal(control("Save access", mine), undefined, "your own access can't be edited here");
	assert.equal(control("Disable", mine), undefined, "and you can't lock yourself out");
	assert.equal($("select", mine), null);
});

test("choosing owner hides the games: an owner has every game", async () => {
	await open("#/team");
	await type("Role", "editor");
	await until(() => $(".access-games", $("form")), "the games picker");
	await type("Role", "owner");
	await until(() => !$(".access-games", $("form")), "no games picker for an owner");
	await type("Email", "all-games-owner@example.com");
	await type("Name", "Everything");
	await click("Invite member");
	await until(() => $(".one-time code"), "the invite link");
	const sent = await server<{ users: { email: string; role: string; games: string }[] }>("/api/users");
	const made = sent.users.find((u) => u.email === "all-games-owner@example.com");
	assert.deepEqual([made?.role, made?.games], ["owner", "*"]);
	await type("Role", "viewer");
	await until(() => $(".access-games", $("form")), "the picker comes back for a viewer");
});

test("a refused or missing clipboard falls back to the older copy, and a copy that fails both ways says so", async () => {
	await open("#/tokens");
	await type("Name", "No clipboard");
	await click("Create token");
	const panel = await until(() => $(".one-time"), "the token");
	let selected = "";
	let works = true;
	Object.defineProperty(win.document, "execCommand", {
		configurable: true,
		value: () => {
			selected = (win.document.activeElement as PageInput | null)?.value ?? "";
			return works;
		},
	});
	const clipboards = [{ writeText: () => Promise.reject(new Error("Write permission denied.")) }, undefined];
	for (const clipboard of clipboards) {
		selected = "";
		Object.defineProperty(globalThis, "navigator", { configurable: true, writable: true, value: { clipboard } });
		await click("Copy", panel);
		await until(() => control("Copied", panel), "the button says it was copied");
		assert.match(selected, /^mw_/);
		assert.equal(win.document.activeElement, control("Copied", panel), "focus is back on the button");
		assert.equal($$("textarea").length, 0, "nothing is left on the page");
		await until(() => control("Copy", panel), "the button to change back");
	}
	works = false;
	await click("Copy", panel);
	await until(() => /Couldn't copy/.test(text($("[role=alert]", panel))), "the failure");
	assert.equal(control("Copied", panel), undefined);
	assert.match($("code", panel)?.textContent ?? "", /^•+$/, "a failed copy does not show the token");
});

test("a one-time secret is announced without its value, and focus goes to Copy", async () => {
	await open("#/tokens");
	await type("Name", "Announced");
	await click("Create token");
	const panel = await until(() => $(".one-time"), "the token");
	assert.equal(win.document.activeElement, control("Copy", panel));
	const secret = await revealed("the token");
	assert.equal(panel?.getAttribute("role"), null, "the secret itself is not a live region");
	const live = $$("[role=status]").map(text);
	assert.ok(live.includes("Token created."), "a polite announcement says what happened");
	assert.ok(!live.some((t) => t.includes(secret)), "and never reads the value");
});

test("many members can be signed in within a minute, whatever the sign-in limit per address", async () => {
	for (let i = 0; i < 12; i++) assert.notEqual((await member("viewer", ["demo"])).cookie, "", `member ${i + 1}`);
});

test("an invite link that was already used shows the server's message", async () => {
	const used = await member("viewer", ["demo"]);
	await open(new URL(used.link).hash, { signedIn: false, shows: ".login" });
	await type("Password", password);
	await click("Set password");
	await until(() => /This link has expired/.test(text($(".login [role=alert]"))), "the 410 message");
	assert.ok(control("Back to sign in"));
	assert.equal(location.hash, new URL(used.link).hash);
});

test("a member who names themself Admin token can't pass for the admin token on the audit page", async () => {
	const pretender = await member("editor", ["demo"], "Admin token");
	const publish = await handle(
		new Request("http://x/api/games/demo/config", {
			method: "PUT",
			headers: { cookie: pretender.cookie },
			body: JSON.stringify({ values: { speed: 4 }, note: "Pretend" }),
		}),
		env,
	);
	assert.equal(publish.status, 200);
	await open("#/audit");
	const row = await until(
		() =>
			$$(".audit-list article").find(
				(el) => text(el).includes("config.publish") && text(el).includes(`<${pretender.email}>`),
			),
		"the member's row, with their email",
	);
	assert.ok(text(row).includes(`Admin token <${pretender.email}>`), text(row));
	const options = $$("option", field("Actor")).map(text);
	assert.ok(options.includes(`Admin token <${pretender.email}>`), options.join(" | "));
	assert.ok(options.includes("Admin token (deployment)"), options.join(" | "));
});

test("Load more fetches the next page of the audit log", async () => {
	for (let i = 0; i < 52; i++)
		await server("/api/games/demo/config", { method: "PUT", body: { values: { speed: i }, note: `Page ${i}` } });
	await open("#/audit");
	await until(() => $$(".audit-list article").length === 50, "the first page");
	await click("Load more");
	await until(() => $$(".audit-list article").length > 50, "the next page");
	assert.match(lastRequest("/api/audit?"), /before=\d+/);
});

// --- games

test("adding a game opens its setup page with its key; a test event from there is received", async () => {
	await open("#/");
	await until(() => /Paper Kites/.test(text($(".portfolio"))), "the demo game's row");
	assert.ok($(".portfolio tbody svg"), "each row carries the week's sparkline");
	await type("Game name", "Kite Runner");
	await click("Add game");
	await until(() => /^#\/g\/p_[0-9a-f]+\/setup$/.test(location.hash), "the setup page");
	await until(() => /Set up Kite Runner/.test(text($(".head"))), "the game's name");
	const game = (await server<Games>("/api/games")).games.find((g) => g.name === "Kite Runner");
	const key = (await server<Game>(`/api/games/${game?.id}`)).public_key ?? "";
	assert.ok(
		$$(".codeblock").some((c) => text(c).includes(`key: "${key}"`)),
		"the snippet carries this game's key",
	);
	assert.match(text(), /Waiting for the first event/);
	assert.equal(document.title, "Kite Runner · Maywind");

	await click(
		"Copy",
		$$(".codeblock").find((c) => text(c).startsWith(key)),
	);
	assert.equal(copied, key);
	await click("Send a test event from here");
	await until(() => /Sent\. It shows up on the Live page/.test(text()), "the confirmation");
	await until(() => /Receiving events from 1 players/.test(text()), "the page to notice the first event");
});

test("sort the portfolio by revenue", async () => {
	const names = ["Sort Low", "Sort High"];
	for (const [i, name] of names.entries()) {
		const { key } = await server<Created>("/api/games", { method: "POST", body: { name } });
		await ingest(key, `install-sort-${i}`, [
			{ type: "session_start" },
			{ type: "business", name: "pack", value: i ? 9 : 1, currency: "USD" },
		]);
	}
	await open("#/");
	const order = () => $$(".portfolio tbody tr").map((r) => text($("a", r)));
	await until(() => names.every((n) => order().includes(n)), "both games' rows");
	await click("Revenue");
	await until(() => $(".portfolio th[aria-sort=descending]"), "revenue sorted high to low");
	assert.ok(order().indexOf("Sort High") < order().indexOf("Sort Low"));
	await click("Revenue");
	await until(() => $(".portfolio th[aria-sort=ascending]"), "revenue sorted low to high");
	assert.ok(order().indexOf("Sort Low") < order().indexOf("Sort High"));
	// The totals add each currency by itself, and the period can change.
	assert.match(text($(".portfolio tfoot")), /Total/);
	// Each game's row is a request of its own (R3-24): one summary per request, however many games there are.
	const asked = (days: number) =>
		requests.filter((r) => /^GET \/api\/games\/[^/]+\/portfolio\?/.test(r) && r.endsWith(`days=${days}`));
	assert.ok(asked(7).length >= names.length, "a request per game");
	assert.ok(!requests.some((r) => r.startsWith("GET /api/portfolio")), "no request for every game at once");
	await click("30 days");
	await until(() => asked(30).length >= names.length && $(".portfolio tfoot"), "the month's figures");
});

test("the Portfolio keeps its figures while another period loads, and shows a game that failed as failed", async () => {
	const { id: broken } = await server<Created>("/api/games", { method: "POST", body: { name: "Breaks Often" } });
	await open("#/");
	const rows = () => $$(".portfolio tbody tr");
	await until(() => rows().some((r) => text(r).includes("Breaks Often")), "its row");
	await until(() => rows().every((r) => !/Loading/.test(text(r))) && $(".portfolio tfoot"), "the week's figures");
	const before = rows().length;
	const real = globalThis.fetch;
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	// The month's figures are slow, and one game's fail.
	Object.assign(globalThis, {
		fetch: async (url: string | URL, init?: RequestInit) => {
			const path = String(url);
			if (!path.includes("/portfolio?") || !path.endsWith("days=30")) return real(url, init);
			await held;
			return path.includes(`/games/${broken}/`)
				? new Response(JSON.stringify({ error: "the database is busy" }), { status: 500 })
				: real(url, init);
		},
	});
	try {
		await click("30 days");
		await tick(80);
		assert.equal(rows().length, before, "the week's figures stay while the month's load");
		assert.doesNotMatch(text($(".main") ?? undefined), /Loading…/);
		release();
		await until(
			() => /Could not load this game’s figures: the database is busy/.test(text($(".portfolio"))),
			"the failure",
		);
		const failed = rows().filter((r) => /Could not load/.test(text(r)));
		assert.equal(failed.length, 1, "only that game's row fails");
		assert.match(text(failed[0]), /Breaks Often/);
		assert.equal(rows().length, before, "every other game still has its row");
		assert.ok(rows().some((r) => /Paper Kites/.test(text(r)) && !/Could not load/.test(text(r))));
	} finally {
		release();
		Object.assign(globalThis, { fetch: real });
	}
});

test("the setup page's test event works when games send to another address than the admin's", async () => {
	// As on a deployment with INGEST_URL set: the snippet names that address, but the page itself may only
	// talk to its own, so the test event has to go there.
	const usual = env;
	env = { ...env, INGEST_URL: "https://in.example" };
	try {
		const { id } = await server<Created>("/api/games", { method: "POST", body: { name: "Two Addresses" } });
		await open(`#/g/${id}/setup`);
		await until(() => /https:\/\/in\.example/.test(text()), "the games' address in the snippet");
		await click("Send a test event from here");
		await until(() => /Sent\./.test(text()), "the confirmation");
		assert.equal(lastRequest("/v1/e"), "POST /v1/e");
		const stored = await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE project_id = ?")
			.bind(id)
			.first<{ n: number }>();
		assert.equal(stored?.n, 2, "the session start and the test event");
	} finally {
		env = usual;
	}
});

test("a game is renamed from setup, and deleted only after its name is typed", async () => {
	const { id } = await server<Created>("/api/games", { method: "POST", body: { name: "Old Name" } });
	await open(`#/g/${id}/setup`);
	await until(() => /Set up Old Name/.test(text()), "the setup page");
	await settled();
	const rename = () => control("Rename") as PageButton | undefined;
	assert.equal(rename()?.disabled, true, "nothing to rename yet");
	await type("Name", "New Name");
	assert.equal(rename()?.disabled, false);
	await click("Rename");
	await until(() => text($(".gamepick")) === "New Name", "the new name in the sidebar");

	const del = () => control("Delete game") as PageButton | undefined;
	assert.equal(del()?.disabled, true);
	await type("Type “New Name” to confirm", "New Nam");
	assert.equal(del()?.disabled, true, "a near miss is not enough");
	await type("Type “New Name” to confirm", "New Name");
	await click("Delete game");
	await until(() => location.hash === "#/", "the games list");
	await until(() => !/New Name/.test(text($(".games"))), "the game to be gone");
	assert.equal(
		(await server<Games>("/api/games")).games.some((g) => g.id === id),
		false,
	);
});

test("setup keeps a game's events for a chosen period, and erases one install only after warning it can't be undone", async (t) => {
	const { id } = await server<Created>("/api/games", { method: "POST", body: { name: "Kept Game" } });
	t.after(() => server(`/api/games/${id}`, { method: "DELETE", body: { confirm: "Kept Game" } }));
	await append(env.DB, id, [sent("erase-me-0001", "design", "tap"), sent("erase-me-0001", "design", "tap")]);
	await open(`#/g/${id}/setup`);
	await until(() => /Set up Kept Game/.test(text()), "the setup page");
	await settled();
	type Read = { retention_days: number | null };
	const keep = () => field("Keep events") as PageInput | undefined;
	assert.equal(keep()?.value, "", "kept forever until someone chooses");
	assert.deepEqual(
		$$("option", keep()).map((o) => text(o)),
		["Forever", "30 days", "90 days", "180 days", "365 days", "730 days"],
	);
	assert.match(text(), /Events are kept until you delete the game/);
	await type("Keep events", "90");
	// The sentence follows the saved game, so it changes once the save is done.
	await until(() => /Events older than 90 days are deleted daily/.test(text()), "the period saved");
	assert.equal((await server<Read>(`/api/games/${id}`)).retention_days, 90);

	const asked: string[] = [];
	let answer = false;
	Object.assign(globalThis, {
		confirm: (message: string) => {
			asked.push(message);
			return answer;
		},
	});
	const erase = () => control("Erase install") as PageButton | undefined;
	assert.equal(erase()?.disabled, true, "nothing to erase yet");
	await type("Install id", "not an id");
	assert.equal(erase()?.disabled, true, "only an install id the SDK would send");
	await type("Install id", "erase-me-0001");
	await click("Erase install");
	assert.match(asked.at(-1) ?? "", /erase-me-0001.*can’t be undone/s);
	assert.equal(lastRequest("/erase"), "", "declined: nothing sent");
	answer = true;
	await click("Erase install");
	await until(() => /Erased install erase-me-0001: 2 events/.test(text()), "the result");
	const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE project_id = ?")
		.bind(id)
		.first<{ n: number }>();
	assert.equal(left?.n, 0);
	// An install the game never saw says so.
	await type("Install id", "erase-me-0002");
	await click("Erase install");
	await until(() => /No install erase-me-0002 in this game/.test(text($(".err"))), "the refusal");

	await type("Keep events", "");
	await until(() => /Events are kept until you delete the game/.test(text()), "kept forever again");
	assert.equal((await server<Read>(`/api/games/${id}`)).retention_days, null);
});

test("setup makes a new game key, shows how to ship it, and turns the old one off only after a warning", async (t) => {
	const made = await server<Created>("/api/games", { method: "POST", body: { name: "Rekeyed Game" } });
	t.after(() => server(`/api/games/${made.id}`, { method: "DELETE", body: { confirm: "Rekeyed Game" } }));
	type Read = { public_key: string; previous_key: string | null };
	const read = () => server<Read>(`/api/games/${made.id}`);
	await open(`#/g/${made.id}/setup`);
	await until(() => control("Make a new key"), "the key panel");
	const asked: string[] = [];
	let answer = false;
	Object.assign(globalThis, {
		confirm: (message: string) => {
			asked.push(message);
			return answer;
		},
	});
	assert.equal(control("Turn off the old key"), undefined, "no old key yet");
	assert.doesNotMatch(text(), /previousKeys/);
	await click("Make a new key");
	await until(() => control("Turn off the old key"), "the old key shown");
	const { public_key: key, previous_key } = await read();
	assert.equal(previous_key, made.key);
	assert.equal(control("Make a new key"), undefined, "one old key at a time");
	assert.ok(text().includes(`key: "${key}"`), "the start code has the new key");
	assert.ok(text().includes(`previousKeys: ["${made.key}"]`), "and names the old one");

	await click("Turn off the old key");
	assert.match(asked.at(-1) ?? "", /can’t be undone/);
	assert.equal((await read()).previous_key, made.key, "declined: still on");
	// Someone else turned it off meanwhile: the refusal is shown.
	answer = true;
	await server(`/api/games/${made.id}/key/previous`, { method: "DELETE" });
	await click("Turn off the old key");
	await until(() => /no old key to turn off/.test(text($(".err"))), "the refusal");
	await until(() => control("Make a new key"), "the panel follows the game");

	await click("Make a new key");
	await until(() => control("Turn off the old key"), "an old key again");
	await click("Turn off the old key");
	await until(() => control("Make a new key"), "turned off");
	assert.equal((await read()).previous_key, null);
});

test("a game, page or dashboard that does not exist says so and offers a way back", async () => {
	await open("#/g/nope/overview");
	await until(() => /No such game/.test(text()), "the message");
	assert.ok(control("See all games"));
	location.hash = "#/g/demo/nowhere";
	await until(() => /Page not found/.test(text()), "the page message");
	assert.ok(control("Back to the overview"));
	location.hash = "#/g/demo/d/missing";
	await until(() => /That dashboard is gone/.test(text()), "the dashboard message");
});

// --- overview and filters

test("the overview shows the numbers the API gives, a finding as its headline, and its charts", async () => {
	await open("#/g/demo/overview");
	const s = await server<Overview>("/api/games/demo/summary");
	await until(() => text($(".hero h2")) === s.insights[0].title, "the headline finding");
	assert.deepEqual(
		$$(".findings li b").map(text),
		s.insights.slice(1).map((f) => f.title),
	);
	const kpi = (label: string) => $$(".kpi").find((k) => text($("span", k)) === label);
	for (const [label, key, unit] of [
		["Active players", "active_installs", "count"],
		["New players", "new_installs", "count"],
		["Day 1 retention", "d1", "percent"],
		["Average session", "session_length", "seconds"],
		["Revenue", "revenue", "money"],
		["Error-free sessions", "error_free_sessions", "percent"],
	] as [string, keyof Summary["current"], Parameters<typeof fmt>[1]][]) {
		assert.equal(text($("b", kpi(label))), fmt(s.current[key], unit, s.currency, true), label);
	}
	assert.match(text(kpi("Active players")), /% vs before/);
	assert.match(text(kpi("Day 1 retention")), /pts vs before/, "rates compare in points");

	const dau = await loaded("Daily players");
	const api = await server<SeriesResult>("/api/games/demo/metrics/dau");
	assert.equal(text($(".big", dau)), `${fmt(api.total, "count")}avg per day`);
	assert.equal($(".wbody svg", dau)?.getAttribute("aria-label"), "Daily players");
	assert.equal($(".legend", dau), null, "one series needs no legend");
	assert.ok($$(".flag text", dau).length >= 1, "release days are flagged");

	const byPlatform = await loaded("New players by platform");
	assert.deepEqual(
		$$(".legend span", byPlatform).map(text).sort(),
		["android", "ios", "linux", "macos", "other", "windows"],
		"two or more series get a legend",
	);
	const colours = Object.fromEntries(
		$$(".legend span", byPlatform).map((sp) => [text(sp), $("i", sp)?.style.background]),
	);
	const versions = await loaded("Version adoption");
	const marks = $$(".flag text", versions).map(text);
	assert.ok(marks.length >= 1, "config changes and experiments are flagged on any chart by day");
	assert.ok(
		!marks.some((m) => /^\d+\.\d/.test(m)),
		`split by version, it does not also flag versions: ${marks.join(", ")}`,
	);
	await loaded("Progression funnel");
	assert.match(text(widget("Progression funnel")), /biggest drop/);
	await loaded("Top errors");

	// A platform keeps its colour on another page.
	location.hash = "#/g/demo/d/audience";
	const active = await loaded("Active players by platform");
	for (const sp of $$(".legend span", active))
		assert.equal($("i", sp)?.style.background, colours[text(sp)], `${text(sp)} keeps its colour`);
});

test("filters refetch for the chosen period and platform, and comparing adds the period before", async () => {
	await open("#/g/demo/overview");
	await loaded("Daily players");
	await click("7 days");
	const weekAgo = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
	await until(() => lastRequest("/summary").includes(`from=${weekAgo}`), "a request for the last 7 days");
	const week = await server<Overview>(`/api/games/demo/summary?${lastRequest("/summary").split("?")[1]}`);
	await until(
		() => text($$(".kpi b")[0]) === fmt(week.current.active_installs, "count", "USD", true),
		"the 7-day figure",
	);
	assert.equal(control("7 days")?.getAttribute("aria-pressed"), "true");
	assert.equal(
		new URLSearchParams(lastRequest("/metrics/dau?").split("?")[1]).get("from"),
		weekAgo,
		"the charts follow the same period",
	);

	await type("Platform", "ios");
	await until(() => lastRequest("/summary")?.includes("platform=ios"), "a request for iOS only");
	const ios = await server<Overview>(`/api/games/demo/summary?${lastRequest("/summary").split("?")[1]}`);
	await until(() => text($$(".kpi b")[0]) === fmt(ios.current.active_installs, "count", "USD", true), "the iOS figure");
	assert.ok(ios.current.active_installs < week.current.active_installs);

	const compare = await until(() => $(".switch input") as PageInput | null, "the compare switch");
	compare.checked = true;
	compare.dispatchEvent(new win.Event("change", { bubbles: true }));
	const dau = await until(() => {
		const w = widget("Daily players");
		return w && $(".big .delta", w) ? w : null;
	}, "the comparison");
	assert.match(text($(".big", dau)), /vs before/);
	assert.equal($$(".wbody svg path[stroke]", dau).length, 2, "the period before is drawn as a second, quiet line");
	assert.equal($(".legend", dau), null, "and stays out of the legend");

	await type("From", "2026-11-01");
	await until(() => lastRequest("/summary")?.includes("from=2026-11-01"), "a request for the chosen dates");
	assert.equal(
		control("7 days")?.getAttribute("aria-pressed"),
		"false",
		"a custom range is no longer one of the presets",
	);
});

test("the date boxes show the period in use, and Today asks for today alone", async () => {
	await open("#/g/demo/overview");
	await loaded("Daily players");
	const dates = () => [field("From")?.value, field("To")?.value];
	const day = (back: number) => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
	assert.deepEqual(dates(), [day(29), day(0)], "the 30 days it opens with");
	await type("To", day(3));
	await until(
		() => lastRequest("/summary").includes(`from=${day(29)}&to=${day(3)}`),
		"a request that moves one end and keeps the other",
	);
	await click("Today");
	await until(() => lastRequest("/summary").includes(`from=${day(0)}&to=${day(0)}`), "a request for today alone");
	assert.deepEqual(dates(), [day(0), day(0)]);
	assert.equal(control("Today")?.getAttribute("aria-pressed"), "true");
	await until(
		() => $$(".kpi .delta").length > 0 && $$(".kpi .delta").every((d) => text(d) === "so far today"),
		"no change against a whole day",
	);
	// Leave nothing in flight when the test ends.
	await until(
		() => $$(".cell").length > 3 && $$(".cell").every((w) => !$(".empty:empty", w) && $("svg, table, .empty", w)),
		"every chart drawn",
	);
});

test("the Overview says how many active players are returning, and that stickiness reads high in a new game", async (t) => {
	const game = async (name: string, rows: EventRow[]) => {
		const made = await server<Created>("/api/games", { method: "POST", body: { name } });
		t.after(() => server(`/api/games/${made.id}`, { method: "DELETE", body: { confirm: name } }));
		await append(env.DB, made.id, rows);
		return made.id;
	};
	const on = (install: string, back: number): EventRow => {
		const ts = now - back * 86_400_000;
		return { ...sent(install, "session_start", "start"), ts, day: new Date(ts).toISOString().slice(0, 10) };
	};
	const young = await game("All new", [on("rn-new-1", 1), on("rn-new-2", 1)]);
	const older = await game("One back", [on("rn-new-3", 1), on("rn-old", 40), on("rn-old", 1)]);
	const kpi = (label: string) => $$(".kpi").find((k) => text($("span", k)) === label);
	const hint = (label: string) => text($(".hint", kpi(label) ?? null));
	await open(`#/g/${young}/overview`);
	await until(() => hint("Active players") === "all new this period", "everyone is new");
	assert.equal(hint("Stickiness"), "reads high: under 30 days of data");
	location.hash = `#/g/${older}/overview`;
	await until(() => hint("Active players") === "1 returning", "one returning player");
	assert.equal(hint("Stickiness"), "", "40 days of data");
});

test("the Overview of a game that has had players never asks to set up the SDK, however quiet the period", async (t) => {
	const { id } = await server<Created>("/api/games", { method: "POST", body: { name: "Quiet Today" } });
	t.after(() => server(`/api/games/${id}`, { method: "DELETE", body: { confirm: "Quiet Today" } }));
	const day = (back: number) => new Date(now - back * 86_400_000).toISOString().slice(0, 10);
	await append(env.DB, id, [
		{ ...sent("quiet-install", "session_start", "start"), ts: now - 10 * 86_400_000, day: day(10) },
	]);
	const title = () => text($(".hero h2"));
	await open(`#/g/${id}/overview`);
	await until(() => title() === "1 player, up from none", "the last 30 days");

	await click("Today");
	await until(() => title() === "No players yet today", "a quiet today");
	assert.equal(control("Set up the SDK", $(".hero")), undefined);

	// The week before had a player, so the fall is the news.
	await click("7 days");
	await until(() => title() === "Players are down 100%", "the fall against the period before");
	assert.equal(control("Set up the SDK", $(".hero")), undefined);

	await type("From", day(25));
	await type("To", day(20));
	await until(() => title() === "No players in this period", "a quiet period with a quiet one before it");
	assert.equal(control("Set up the SDK", $(".hero")), undefined);
	await settled();
});

test("the Hour switch draws hourly charts for ranges of 14 days or less, and only for metrics that can", async () => {
	await open("#/g/demo/overview");
	await loaded("Daily players");
	assert.equal(control("Hour"), undefined, "not offered over 30 days");
	await click("7 days");
	await click("Hour");
	assert.equal(control("Hour")?.getAttribute("aria-pressed"), "true");
	await until(() => lastRequest("/metrics/dau?")?.includes("grain=hour"), "an hourly request");
	assert.ok(!lastRequest("/metrics/d1?")?.includes("grain"), "a metric that is only daily stays by day");
	const w = await loaded("Daily players");
	await click("Show as a table", w);
	await until(() => $$("th", w).map(text)[0] === "Hour (UTC)", "hourly rows");
	// Six whole days and today up to the current hour (the test may cross an hour).
	const todayHours = $$("tbody tr", w).length - 6 * 24;
	assert.ok(todayHours >= 1 && todayHours <= new Date().getUTCHours() + 1, `${todayHours} hours of today`);
	await click("30 days");
	assert.equal(control("Hour"), undefined, "gone again over 14 days");
	await until(() => !lastRequest("/metrics/dau?")?.includes("grain"), "a daily request");
	// Leave nothing in flight when the test ends.
	await until(
		() => $$(".cell").length > 3 && $$(".cell").every((w) => !$(".empty:empty", w) && $("svg, table, .empty", w)),
		"every chart drawn",
	);
});

// --- widgets

test("a widget explains itself, turns into a table, and downloads as CSV", async (t) => {
	await open("#/g/demo/overview");
	const w = await loaded("Daily players");
	await click("What is this?", w);
	assert.equal(text($(".about", w)), METRIC.dau.about);
	await click("Show as a table", w);
	await until(() => $("table.data", w), "the table");
	assert.deepEqual($$("th", w).map(text), ["Day", "Daily players"]);
	assert.equal($$("tbody tr", w).length, 30);
	assert.equal(text($("tbody td", w)), new Date().toISOString().slice(0, 10), "newest day first");

	const blobs = downloadedFiles(t);
	await click("Download CSV", w);
	assert.deepEqual(downloads, ["dau.csv"]);
	const lines = (await blobs[0].text()).split("\n");
	assert.equal(lines[0], "Day,Daily players");
	assert.equal(lines.length, 31);
});

test("a chart's tooltip lists every series, and the arrow keys move it", async () => {
	await open("#/g/demo/overview");
	const w = await loaded("New players by platform");
	const svg = $(".wbody svg", w);
	const key = (k: string) => {
		svg?.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true }));
		return tick();
	};
	assert.equal($(".tip", w), null);
	await key("ArrowRight");
	const days = (await server<SeriesResult>("/api/games/demo/metrics/new_installs?dim=platform")).days;
	const label = (d: string) =>
		new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
	assert.equal(text($(".tip h4", w)), label(days[0]));
	assert.deepEqual($$(".tip em", w).map(text).sort(), ["android", "ios", "linux", "macos", "other", "windows"]);
	await key("ArrowRight");
	assert.equal(text($(".tip h4", w)), label(days[1]));
	await key("ArrowLeft");
	assert.equal(text($(".tip h4", w)), label(days[0]));
	await key("Escape");
	assert.equal($(".tip", w), null);
});

test("a distribution draws a bar per bin with values, marks the median, and its tooltip gives the bin's share", async () => {
	await open("#/g/demo/d/engagement");
	const w = await loaded("Session length spread");
	const svg = $(".wbody svg", w);
	assert.ok(svg);
	assert.equal(svg.getAttribute("role"), "img");
	const answer = await server<HistogramResult>("/api/games/demo/metrics/session_length_dist");
	assert.ok(answer.bins.length > 1 && answer.median !== null);
	assert.equal($$("path", svg).length, answer.bins.filter((b) => b.n > 0).length, "a bar for each bin with values");
	assert.match(text($(".flag text", svg)), /^median /);
	const key = (k: string) => {
		svg.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true }));
		return tick();
	};
	await key("ArrowRight");
	assert.match(text($(".tip h4", w)), / to /);
	const shown = answer.bins.reduce((n, b) => n + b.n, 0);
	const share = `${Math.round((answer.bins[0].n / shown) * 1000) / 10}%`;
	assert.match(text($(".tip", w)), new RegExp(`Count.*\\(${share.replace(".", "\\.")}\\)`));
	assert.deepEqual($$(".tip em", w).map(text), ["Count", "Median", "90th percentile"]);
	await key("Escape");
	assert.equal($(".tip", w), null);
});

// --- dashboards

test("a built-in dashboard is duplicated, edited, saved and deleted", async () => {
	await open("#/g/demo/d/quality");
	await loaded("Error-free sessions");
	assert.match(text($(".head")), /Quality.*Errors your players hit/);
	await click("Duplicate to customise");
	await until(() => /^#\/g\/demo\/d\/d[a-z0-9]+$/.test(location.hash), "the copy");
	const id = location.hash.split("/").at(-1);
	await until(() => text($(".head h1")) === "Quality (mine)", "the copy's name");
	assert.ok(control("Quality (mine)", $(".side")), "it is in the sidebar");
	const before = (await server<Boards>("/api/games/demo/dashboards")).dashboards.find((d) => d.id === id);
	assert.ok(before, "the copy is saved");

	await click("Edit");
	await type("Dashboard name", "Crashes");
	const first = () => text($("section.cell h3"));
	assert.equal(first(), "Error-free sessions");
	await click("Move later", $("section.cell"));
	assert.equal(first(), "Errors by severity", "the first chart moved one place later");
	await click("Remove", $("section.cell"));
	assert.equal($$("section.cell").length, before.layout.length - 1);
	await click("Change width", $("section.cell"));

	await click("Add a chart");
	const drawer = await until(() => $(".drawer"), "the chart picker");
	await type("Search metrics, e.g. retention, revenue, level", "zzzz", drawer);
	assert.match(text(drawer), /No metric matches “zzzz”/);
	await type("Search metrics, e.g. retention, revenue, level", "paying", drawer);
	await click("Paying players", drawer);
	assert.equal(text($("header h2", drawer)), "Paying players");
	await type("Split by", "platform", drawer);
	await until(() => /Paying players by platform/.test(text($("section.cell h3", drawer))), "the preview to follow");
	await click("Table", drawer);
	await type("Title (optional)", "Who pays", drawer);
	await click("Add to dashboard", drawer);
	await click("Close", drawer);
	await click("Save dashboard");
	await until(() => text($(".head h1")) === "Crashes", "the saved name");

	const after = (await server<Boards>("/api/games/demo/dashboards")).dashboards.find((d) => d.id === id);
	assert.ok(after, "the dashboard is still there");
	assert.equal(after.name, "Crashes");
	assert.equal(after.layout.length, before.layout.length);
	assert.deepEqual(after.layout.at(-1), {
		metric: "paying_installs",
		w: 6,
		dim: "platform",
		viz: "table",
		title: "Who pays",
	});
	assert.deepEqual(
		[after.layout[0].metric, after.layout[0].w],
		["error_free_sessions", 8],
		"the chart left in front, one step wider",
	);
	assert.equal(
		after.layout.some((w) => w.title === "Errors by severity"),
		false,
		"the removed chart is gone",
	);

	await click("Delete");
	await until(() => location.hash === "#/g/demo/overview", "the overview");
	assert.equal(
		(await server<Boards>("/api/games/demo/dashboards")).dashboards.some((d) => d.id === id),
		false,
	);
});

test("dashboards are put in order and hidden on the Arrange page, and the sidebar follows", async (t) => {
	t.after(() => server("/api/games/demo/dashboards", { method: "PUT", body: { order: [], hidden: [] } }));
	const side = () =>
		$$("a.nav", $(".side"))
			.filter((a) => a.getAttribute("href")?.includes("/d/"))
			.map(text);
	const rows = () => $$(".arrange li").map((li) => text($("b", li)));
	await open("#/g/demo/overview");
	await until(() => side().length > 8, "the sidebar's dashboards");
	assert.deepEqual(side().slice(0, 3), ["Engagement", "Retention", "Progression"]);

	await click("Arrange", $(".side"));
	await until(() => rows().length > 8, "the Arrange page");
	await click("Move Retention up");
	assert.deepEqual(rows().slice(0, 2), ["Retention", "Engagement"]);
	await click("Move Retention up");
	assert.equal(rows()[0], "Retention", "the first one stays first");
	await click("Move Progression down");
	const show = field("Show Economy") as PageInput;
	show.checked = false;
	show.dispatchEvent(new win.Event("change", { bubbles: true }));
	await tick();
	assert.equal(side()[0], "Engagement", "nothing changes before it is saved");
	await click("Save");
	await until(() => side()[0] === "Retention", "the sidebar's new order");
	assert.deepEqual(side().slice(0, 4), ["Retention", "Engagement", "Monetization", "Progression"]);
	assert.ok(!side().includes("Economy"), "hidden");

	// Hidden only from the sidebar: its address and the command palette still open it.
	win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
	const palette = await until(() => $(".palette"), "the palette");
	assert.ok($$("[role=option]", palette).some((o) => text(o) === "EconomyDashboard"));
	await open("#/g/demo/d/economy");
	await until(() => text($(".head h1")) === "Economy", "the hidden dashboard, by its address");

	await open("#/g/demo/dashboards");
	await until(() => rows()[0] === "Retention", "the saved order, after a reload");
	await click("Use the default order");
	await until(() => side()[0] === "Engagement" && side().includes("Economy"), "every dashboard back in its place");
	assert.equal(rows()[0], "Engagement");
});

test("a new dashboard opens empty, ready for its first chart; cancelling an edit changes nothing", async () => {
	await open("#/g/demo/overview");
	await click("New dashboard");
	await until(() => /^#\/g\/demo\/d\/d[a-z0-9]+$/.test(location.hash), "the new dashboard");
	const id = location.hash.split("/").at(-1);
	const drawer = await until(() => $(".drawer"), "the chart picker, opened for you");
	await click("Top errors", drawer);
	assert.match(text(drawer), /Only messages containing \(optional\)/);
	await click("Back", drawer);
	await click("Event count", drawer);
	assert.match(text(drawer), /Which event\?/);
	await click("Add to dashboard", drawer);
	await click("Cancel");
	assert.match(text(), /An empty dashboard/);
	assert.deepEqual(
		(await server<Boards>("/api/games/demo/dashboards")).dashboards.find((d) => d.id === id)?.layout,
		[],
	);
	await server(`/api/games/demo/dashboards/${id}`, { method: "DELETE" });
});

type Shares = { shares: { id: string; dashboard: string; expires_at: number | null }[] };
type Templates = { templates: { id: string; name: string; layout: Dashboard["layout"] }[] };

test("a share link opens its dashboard alone and read-only, and says so once it is revoked", async () => {
	const layout = [{ metric: "dau", w: 6 }];
	await server("/api/games/demo/dashboards/for_partners", {
		method: "PUT",
		body: { name: "For partners", layout },
	});
	const made = await server<{ id: string; link: string }>("/api/games/demo/shares", {
		method: "POST",
		body: { dashboard: "for_partners" },
	});
	const token = made.link.split("#/s/")[1];
	await open(`#/s/${token}`, { signedIn: false, shows: ".shared" });
	await loaded("Daily players");
	assert.match(text($(".shared")), /Shared from Maywind/);
	assert.match(text($(".shared")), /Paper Kites/, "the game's name");
	assert.equal(text($(".shared h1")), "For partners");
	assert.equal($(".side"), null, "no sidebar, no account, no other pages");
	for (const gone of [
		"Edit",
		"Delete",
		"Duplicate",
		"Share link…",
		"Save as template",
		"New from template",
		"Sign out",
	])
		assert.equal(control(gone), undefined, `no "${gone}"`);
	await type("Platform", "ios");
	await until(() => lastRequest("/metrics/dau").includes("platform=ios"), "the chart for iOS");
	await loaded("Daily players");
	// The token goes in a header only: no address the app asked for carries it.
	assert.ok(requests.length > 0 && requests.every((r) => !r.includes(token)), requests.join(" | "));
	assert.ok(
		requests.every((r) =>
			/^GET \/api\/(me|games\/demo|games\/demo\/dashboards|games\/demo\/metrics\/dau\?.*)$/.test(r),
		),
		requests.join(" | "),
	);

	await server(`/api/games/demo/shares/${made.id}`, { method: "DELETE" });
	await open(`#/s/${token}`, { signedIn: false, shows: ".shared" });
	await until(() => /no longer works/.test(text($(".shared"))), "the link says it stopped working");
	await server("/api/games/demo/dashboards/for_partners", { method: "DELETE" });
});

test("a dashboard is shared from its menu: the link shows once, is listed, and is revoked", async () => {
	await server("/api/games/demo/dashboards/to_share", {
		method: "PUT",
		body: { name: "To share", layout: [{ metric: "dau", w: 6 }] },
	});
	await open("#/g/demo/d/to_share");
	await loaded("Daily players");
	await click("Share link…");
	const panel = await until(() => $(".shares"), "the share links");
	await until(() => /No links yet/.test(text(panel)), "an empty list");
	await type("Expires in days (empty for never)", "7", panel);
	await click("Create link", panel);
	assert.match(await until(() => $(".one-time code", panel)?.textContent, "the new link"), /^•+$/, "hidden at first");
	await click("Copy", panel);
	const link = copied;
	assert.match(link, /^http:\/\/x\/#\/s\/mws_[0-9a-f]{64}$/);
	await until(() => control("Copied", panel), "the button says so");
	assert.equal(await revealed("the new link", panel), link);
	await until(() => $$("li", panel).length === 1, "the link in the list");
	assert.match(text($("li", panel)), /expires/);
	const listed = (await server<Shares>("/api/games/demo/shares")).shares.filter((s) => s.dashboard === "to_share");
	assert.equal(listed.length, 1);
	assert.ok(listed[0].expires_at && listed[0].expires_at > Date.now() + 6 * 86400000);
	await click("Revoke", panel);
	await until(() => $$("li", panel).length === 0, "the link gone from the list");
	assert.equal(
		(await server<Shares>("/api/games/demo/shares")).shares.some((s) => s.dashboard === "to_share"),
		false,
	);
	await server("/api/games/demo/dashboards/to_share", { method: "DELETE" });
});

test("a dashboard saved as a template starts the same dashboard in another game", async () => {
	const other = await server<Created>("/api/games", { method: "POST", body: { name: "Template target" } });
	await open("#/g/demo/d/retention");
	await loaded("Retention by first day");
	await click("Save as template");
	await until(() => /Saved as a template/.test(text($(".main"))), "the template saved");
	const template = (await server<Templates>("/api/templates")).templates.find((t) => t.name === "Retention");
	assert.ok(template, "the template is listed");

	location.hash = `#/g/${other.id}/d/engagement`;
	await until(() => text($(".head h1")) === "Engagement", "another game's dashboard");
	await click("New from template");
	const list = await until(() => $(".templates"), "the templates");
	await click("Retention", list);
	await until(() => new RegExp(`^#/g/${other.id}/d/d[a-z0-9]+$`).test(location.hash), "the new dashboard");
	await until(() => text($(".head h1")) === "Retention", "named as the template");
	const made = (await server<Boards>(`/api/games/${other.id}/dashboards`)).dashboards;
	assert.equal(made.length, 1);
	assert.deepEqual(made[0].layout, template.layout);
	await server(`/api/templates/${template.id}`, { method: "DELETE" });
});

test("the Performance dashboard shows web vitals in milliseconds and seconds, and frame rate", async () => {
	await open("#/g/demo/d/performance");
	await until(() => text($(".side [aria-current=page]")) === "Performance", "the current dashboard, marked");
	const lcp = await loaded("Largest contentful paint");
	const api = await server<SeriesResult>("/api/games/demo/metrics/lcp");
	const lcpTotal = api.total ?? 0;
	assert.ok(lcpTotal > 500 && lcpTotal < 10000, `a believable demo LCP, got ${api.total}`);
	assert.equal(text($(".big", lcp)), `${fmt(api.total, "ms")}overall`);
	assert.match(text($(".big", lcp)), / s| ms/);
	await click("What is this?", lcp);
	assert.match(text($(".about", lcp)), /75th percentile|three in four/);
	const fps = await loaded("Frame rate");
	assert.equal(
		text($(".big", fps)),
		`${fmt((await server<SeriesResult>("/api/games/demo/metrics/fps")).total, "number")}overall`,
	);
	const split = await loaded("Largest contentful paint by platform");
	assert.deepEqual($$(".legend span", split).map(text).sort(), [
		"android",
		"ios",
		"linux",
		"macos",
		"other",
		"windows",
	]);
});

// --- remote config and A/B tests

test("remote config: settings are added, checked, published, removed and restored", async () => {
	const { id, key } = await server<Created>("/api/games", { method: "POST", body: { name: "Tuned" } });
	const live = async () => (await (await handle(new Request(`http://x/v1/c?k=${key}`), env)).json<Served>()).values;
	await open(`#/g/${id}/config`);
	await until(() => /Nothing published yet/.test(text()), "the empty config");
	await settled();
	await click("Add a setting");
	await type("Setting name", "wind_speed");
	await type("Value", "fast");
	await click("Publish version 1");
	await until(() => /“wind_speed” needs a number/.test(text($(".note.bad"))), "the refusal");
	assert.deepEqual(await live(), {}, "nothing was published");
	await type("Value", "1.5");
	await click("Add a setting");
	const rows = () => $$("table.cfg tr");
	await type("Setting name", "shop_open", rows()[1]);
	await type("Type", "switch", rows()[1]);
	assert.match(text(), /2 changes not published yet/);
	await type("What changed and why (optional)", "launch settings");
	await click("Publish version 1");
	await until(() => /Version 1 is live/.test(text()), "version 1");
	await settled();
	assert.deepEqual(await live(), { wind_speed: 1.5, shop_open: true });
	assert.match(text(), /Version 1 .* ago: launch settings/);
	assert.match(text($(".codeblock")), /maywind\.config\("wind_speed", 1\)/);

	await click("Remove this setting", rows()[1]);
	assert.match(text(), /1 change not published yet \(removing shop_open\)/);
	await click("Publish version 2");
	await until(() => /Version 2 is live/.test(text()), "version 2");
	await settled();
	assert.deepEqual(await live(), { wind_speed: 1.5 });

	await click("Restore settings");
	assert.equal(rows().length, 2, "version 1 is back in the editor");
	assert.deepEqual(await live(), { wind_speed: 1.5 }, "but nothing changes for players until it is published");
	await click("Discard");
	assert.equal(rows().length, 1);
});

test("A/B tests: results show per group, and a test is drafted, started, stopped and deleted", async () => {
	await open("#/g/demo/tests");
	const demo = (await server<Tests>("/api/games/demo/experiments")).experiments[0];
	const panel = await until(() => $$(".panel").find((p) => text($("h2", p)) === demo.name), "the demo's test");
	assert.deepEqual(
		$$("table:not([aria-label]) tbody tr td:first-child", panel).map(text),
		demo.variants.map((v) => v.name),
	);
	assert.equal(
		text($$("table:not([aria-label]) tbody tr", panel)[0].children[2]),
		fmt(demo.results[0].installs, "count"),
	);
	assert.match(text(panel), /Running for/);
	assert.ok(text(panel).includes(demo.verdict.sentence), "the server's verdict sits on top");
	assert.doesNotMatch(text(panel), /NaN|Infinity/);
	assert.match(
		text($$("table:not([aria-label]) tbody tr", panel)[1].children[3]),
		/[+-]\d+%|no clear difference yet|too few players yet/,
		"the second group's day 1 is compared with the first",
	);

	await click("New test");
	await type("Id, used in code", "kite_size");
	await type("Variants", "{not json");
	await click("Save as draft");
	await until(() => /Variants must be valid JSON/.test(text($(".note.bad"))), "the JSON refusal");
	await type("Variants", '[{"name":"control","weight":1,"values":{}}]');
	await click("Save as draft");
	await until(() => /2 to 6 variants/.test(text($(".note.bad"))), "the server's refusal");
	await type("Variants", '[{"name":"control","weight":1,"values":{}},{"name":"big","weight":1,"values":{"kite":2}}]');
	await click("Save as draft");
	const mine = () => $$(".panel").find((p) => text($(".mono", p)) === "kite_size");
	await until(() => mine() && /Draft/.test(text(mine())), "the draft");
	assert.match(text(mine()), /kite = 2/);
	assert.match(text(mine()), /the normal settings/);
	const running = async () =>
		(await (await handle(new Request("http://x/v1/c?k=pk_demo"), env)).json<Served>()).experiments.map((e) => e.id);
	assert.equal((await running()).includes("kite_size"), false);
	await click("Start", mine());
	await until(() => /Running for/.test(text(mine())), "it to start");
	assert.equal((await running()).includes("kite_size"), true, "games now download it");
	await click("Stop", mine());
	await until(() => /Stopped/.test(text(mine())), "it to stop");
	await click("Delete", mine());
	await until(() => !mine(), "it to be gone");
	assert.equal(
		(await server<Tests>("/api/games/demo/experiments")).experiments.some((e) => e.id === "kite_size"),
		false,
	);
});

// --- rules, preview and the experiment plan

// One event as the game would send it, today (the same shape the daily review's tests build their games from).
const sent = (install: string, type: string, name: string, status: string | null = null): EventRow => ({
	install_id: install,
	session_id: `s-${install}`,
	platform: "windows",
	runtime: "browser",
	version: "1.0.0",
	type,
	name,
	status,
	value: null,
	item: null,
	currency: null,
	fields: null,
	detail: null,
	fp: null,
	country: null,
	ts: now,
	day: today,
});
type ConfigReply = { version: number; values: Record<string, unknown>; rules: ConfigRule[] };

test("plan an experiment and see days to result", async () => {
	await server("/api/games/demo/segments/kite_fans", {
		method: "PUT",
		body: {
			name: "Kite fans",
			def: { match: "all", rules: [{ kind: "attr", attr: "platform", op: "is", values: ["ios"] }] },
		},
	});
	await open("#/g/demo/tests");
	await click("New test");
	await type("Id, used in code", "kite_plan");
	const estimate = () => text($("[aria-label=Estimate]") ?? undefined);
	const first = await until(() => /Each group needs about/.test(estimate()) && estimate(), "the estimate");
	assert.match(first, /that takes about \d+ days/, "the wait comes from the last 30 days' new installs");
	await type("Smallest change worth finding", "40");
	await until(() => estimate() !== first, "a bigger change needs fewer players");
	await type("Share of players", "50");
	await until(() => /50% of them in the test/.test(estimate()), "the share in the estimate");
	await type("Primary metric", "d7");
	await type("When the answer is clear", "stop");
	await until(() => lastRequest("/segments"), "the saved segments to be asked for");
	await settled();
	await click("Limit to an audience");
	await type("Value", "ios");
	await click("Add a condition");
	await type(
		"Condition on",
		"segment",
		$$(".row")
			.filter((r) => $("select[aria-label='Condition on']", r))
			.at(-1),
	);
	assert.match(text(), /A new or edited segment takes effect after the next daily refresh/);
	await click("Save as draft");
	const mine = () => $$(".panel").find((p) => text($(".mono", p)) === "kite_plan");
	await until(() => (mine() && /Draft/.test(text(mine()))) || text($(".note.bad")), "the draft");
	const saved = (await server<Tests>("/api/games/demo/experiments")).experiments.find((e) => e.id === "kite_plan");
	assert.ok(saved, `the draft was saved. On screen: ${text($(".note.bad"))}`);
	const draft = saved as unknown as { plan: Plan; traffic: number; audience: Audience; status: string };
	assert.deepEqual(draft.plan, { primary: "d7", mde: 0.4, auto: "stop" });
	assert.equal(draft.traffic, 50);
	assert.equal(draft.status, "draft");
	assert.deepEqual(draft.audience.conditions[0], { attr: "platform", op: "is", values: ["ios"] });
	await until(
		() => mine() && /Judged on “Came back on day 7”, looking for a 40% change/.test(text(mine())),
		"the plan line",
	);
	assert.match(text(mine()), /platform is ios/);
	assert.ok(control("Edit plan", mine()), "a draft's plan can be edited");
	assert.deepEqual(draft.audience.conditions[1], { segment: "kite_fans" });
	await server("/api/games/demo/experiments/kite_plan", { method: "DELETE" });
	await server("/api/games/demo/segments/kite_fans", { method: "DELETE" });
});

test("roll out the winner from the verdict card", async () => {
	const { id } = await server<Created>("/api/games", { method: "POST", body: { name: "Rollout Card" } });
	await server(`/api/games/${id}/config`, { method: "PUT", body: { values: { speed: 1 }, expected_version: 0 } });
	await server(`/api/games/${id}/experiments`, {
		method: "PUT",
		body: {
			id: "pace",
			name: "Is it too slow?",
			goal: "win",
			status: "running",
			variants: [
				{ name: "control", weight: 1, values: {} },
				{ name: "fast", weight: 1, values: { speed: 3 } },
			],
			plan: { primary: "goal", mde: 0.1, auto: "off" },
		},
	});
	// fast reaches the goal six times as often: a clear winner well before the planned sample.
	const events: EventRow[] = [];
	const assignments: Assignment[] = [];
	for (const [variant, installs, goal] of [
		["control", 100, 10],
		["fast", 100, 60],
	] as const)
		for (let i = 0; i < installs; i++) {
			const install = `${variant}-${i}`;
			events.push(sent(install, "progress", "level-1", "complete"));
			if (i < goal) events.push(sent(install, "design", "win"));
			assignments.push({ experiment: "pace", install_id: install, variant, day: today });
		}
	await append(env.DB, id, events, assignments);

	await open(`#/g/${id}/tests`);
	await until(() => /Roll it out/.test(text($(".verdict"))), "the winner's sentence");
	assert.ok($("svg[aria-label^='Intervals']"), "the primary metric's intervals are drawn as bars");
	assert.match(text($("svg[aria-label^='Intervals']")), /fast/);
	const cells = $$("table.data:not([aria-label]) tbody tr")[1].children;
	assert.match(text(cells[4]), /[+-]\d+%|no clear difference yet|too few players yet/, "day 7 is compared again");
	assert.match(
		text(cells[6]),
		/[+-]\d+%|no clear difference yet|too few players yet|clearly different/,
		"so are payers",
	);
	assert.match(text($("table[aria-label=Guardrails]")), /Error-free sessions/);
	assert.ok(control("Keep running"), "the owner can leave it running");
	await type("Roll out to", "50");
	assert.match(text($("output", $("input[aria-label='Roll out to']")?.closest("label"))), /50%/, "the share is shown");
	await click("Roll out fast");
	await until(() => /Stopped/.test(text($(".panel .pill"))), "the experiment to stop");
	const config = await server<ConfigReply>(`/api/games/${id}/config`);
	assert.equal(config.version, 2);
	assert.deepEqual(config.values, { speed: 1 }, "at 50% the values ride in a rule, not the base");
	assert.deepEqual(
		config.rules.map((r) => [r.id, r.rollout, r.values]),
		[["exp:pace", 50, { speed: 3 }]],
	);
});

test("a stopped test older than the 20 most recent shows that its results aren't kept", async () => {
	const { id } = await server<Created>("/api/games", { method: "POST", body: { name: "Many Stopped" } });
	const variants = JSON.stringify([
		{ name: "control", weight: 1, values: {} },
		{ name: "fast", weight: 1, values: { speed: 3 } },
	]);
	await env.DB.batch(
		Array.from({ length: 21 }, (_, i) =>
			env.DB.prepare(
				"INSERT INTO experiments (project_id, id, name, status, variants, traffic, created_at, started_at, stopped_at) VALUES (?, ?, ?, 'stopped', ?, 100, ?, ?, ?)",
			).bind(id, `t${i}`, `Test ${i}`, variants, i, i, 1000 + i),
		),
	);
	await open(`#/g/${id}/tests`);
	const panel = (name: string) => $$(".panel").find((p) => text($("h2", p)) === name);
	const oldest = await until(() => panel("Test 0"), "the oldest test");
	assert.match(text(oldest), /Results are kept for the 20 most recent tests\./);
	assert.equal($(".verdict", oldest), null, "no verdict");
	const recent = panel("Test 20");
	assert.ok(recent && $(".verdict", recent), "a recent one keeps its verdict");
	assert.doesNotMatch(text(recent), /Results are kept/);
});

test("preview config as iOS in DE, with rules edited, published and a deleted segment shown as broken", async () => {
	const { id } = await server<Created>("/api/games", { method: "POST", body: { name: "Rules Page" } });
	const rules: ConfigRule[] = [
		{
			id: "ios_speed",
			name: "iOS speed",
			audience: { match: "all", conditions: [{ attr: "platform", op: "is", values: ["ios"] }] },
			rollout: 100,
			values: { speed: 2 },
		},
		{
			id: "germany",
			name: "Germany",
			audience: { match: "all", conditions: [{ attr: "country", op: "is", values: ["DE"] }] },
			rollout: 100,
			values: { speed: 3, greeting: "Hallo" },
		},
		{
			id: "old_fans",
			name: "Old fans",
			audience: { match: "all", conditions: [{ segment: "gone" }] },
			rollout: 100,
			values: { badge: true },
		},
	];
	await server(`/api/games/${id}/config`, {
		method: "PUT",
		body: { values: { speed: 1 }, rules, expected_version: 0 },
	});
	await open(`#/g/${id}/config`);
	await until(() => /Version 1 is live/.test(text()), "the config");
	await settled();
	const resolved = () => text($("[aria-label='Resolved values']"));
	const values = () =>
		Object.fromEntries($$("[aria-label='Resolved values'] tr").map((r) => [text(r.children[0]), text(r.children[1])]));
	assert.match(resolved(), /No rule applies/);
	assert.deepEqual(values(), { speed: "1" });
	const preview = () => $$(".panel").find((p) => text($("h2", p)) === "Preview as…");
	await type("Platform", "ios", preview());
	await type("Country", "de", preview());
	await until(() => /Rules that apply: iOS speed, Germany/.test(resolved()), `both rules to apply: ${resolved()}`);
	assert.deepEqual(values(), { speed: "3", greeting: '"Hallo"' }, "the later rule wins");
	await type("Country", "", preview());
	await until(() => values().speed === "2", "the German rule to stop applying");

	assert.match(text(), /The segment “gone” was deleted, so this condition never matches/);
	assert.match(text(), /A new or edited segment takes effect after the next daily refresh/);
	assert.match(text(), /It keeps today's rules/, "restoring says what happens to the rules");
	assert.ok(control("Restore settings") === undefined, "the live version has nothing to restore");

	await click("Add a rule");
	const card = () => $$("section[aria-label^='Rule ']").at(-1);
	// A rule just added has no name yet: the preview still names it.
	await until(() => /Rules that apply: iOS speed, a new rule\./.test(resolved()), `the new rule named: ${resolved()}`);
	await type("Rule name", "Windows boost", card());
	await click("Limit to an audience", card());
	await type("Value", "windows", card());
	await click("Add a value", card());
	await type("Rule setting name", "speed", card());
	await type("Rule value", "5", card());
	await type("Rollout", "40", card());
	assert.match(text($("output", card())), /40%/, "the slider shows its value");
	await until(() => /1 change not published yet \(rules changed\)/.test(text()), "the unpublished change");
	await click("Publish version 2");
	await until(() => /Version 2 is live/.test(text()), "version 2");
	const after = await server<ConfigReply>(`/api/games/${id}/config`);
	assert.equal(after.rules.length, 4);
	assert.deepEqual(after.rules[3], {
		id: "windows_boost",
		name: "Windows boost",
		audience: { match: "all", conditions: [{ attr: "platform", op: "is", values: ["windows"] }] },
		rollout: 40,
		values: { speed: 5 },
	});
	assert.deepEqual(after.values, { speed: 1 }, "the base values are unchanged");
});

// --- live

test("the live page shows who is playing and describes each event as it arrives", async () => {
	const { id, key } = await server<Created>("/api/games", { method: "POST", body: { name: "Live One" } });
	await ingest(key, "install-live1", [
		{ type: "session_start" },
		{ type: "progress", name: "level-1", status: "start" },
		{ type: "progress", name: "level-1", status: "complete" },
		{ type: "progress", name: "level-2", status: "fail" },
		{ type: "business", name: "coin_pack", value: 1.99, currency: "USD" },
		{ type: "resource", name: "coins", status: "sink", value: 20 },
		{ type: "ad", name: "level_end", status: "show" },
		{ type: "error", name: "Boss crashed" },
		{ type: "design", name: "shop:open" },
	]);
	await open(`#/g/${id}/live`);
	await until(() => $$(".ticker li").length >= 9, "the events");
	assert.deepEqual($$(".ticker li span").map(text).reverse(), [
		"started playing",
		"started level-1",
		"completed level-1",
		"failed level-2",
		"bought coin_pack",
		"spent 20 coins",
		"ad show at level_end",
		"error: Boss crashed",
		"shop:open",
	]);
	const kpi = (label: string) =>
		text(
			$(
				"b",
				$$(".kpi").find((k) => text($("span", k)) === label),
			),
		);
	assert.equal(kpi("Playing now"), "1");
	assert.equal(kpi("Sessions"), "1");
	await until(() => $$(".lane").map(text).includes("level-1"), "a lane per stage");
	assert.equal(control("Send demo players"), undefined, "only the demo game can be sent pretend players");

	location.hash = "#/g/demo/live";
	await click("Send demo players");
	await until(() => lastRequest("POST /api/games/demo/simulate"), "the simulate call");
	assert.match(text(control("Players arriving…") ?? win.document.body), /Players arriving/);
});

// --- the Errors page

test("the Errors page lists groups as text, resolves one with a note, and lists a regression first", async () => {
	const { id, key } = await server<Created>("/api/games", { method: "POST", body: { name: "Errors One" } });
	const hostile = "<img src=x onerror=alert(1)>";
	await ingest(key, "install-err1", [
		{ type: "error", name: hostile, detail: "<i>stack</i>\n    at spawn (game.js:1:2)" },
		{ type: "error", name: "Quiet failure", detail: "at quiet (quiet.js:3:4)" },
	]);
	await open(`#/g/${id}/errors`);
	await until(
		() => /Errors/.test(text($(".head h1"))) && $$("table[aria-label='Error groups'] tbody tr").length === 2,
		"two groups",
	);
	const row = $$("table[aria-label='Error groups'] tbody tr").find((r) => text(r).includes(hostile));
	assert.ok(row, "the message is on screen as text");
	assert.equal($("img", $(".main")), null, "no markup from the game became an element");
	(await until(() => $("button.linklike", row), "the group's name")).click();
	await until(() => $(".errdetail pre") && /<i>stack<\/i>/.test(text($(".errdetail pre"))), "its stack as text");
	assert.equal($("i", $(".errdetail")), null);
	await type("Note", "Fixed in the next build");
	await click("Resolve");
	await until(() => lastRequest("PATCH /api/games/"), "the status change");
	assert.match(lastRequest("PATCH"), /\/errors\/[0-9a-f]{16}$/);
	await until(() => /resolved/.test(text($(".errdetail h2"))), "the new status");
	const saved = await server<{ groups: { status: string; note: string | null; id: string }[] }>(
		`/api/games/${id}/errors`,
	);
	const resolved = saved.groups.find((g) => g.status === "resolved");
	assert.equal(resolved?.note, "Fixed in the next build");
	assert.equal(saved.groups.filter((g) => g.status === "open").length, 1);

	// Seen in a version it was not resolved in: regressed, and the filter finds it.
	await env.DB.prepare("UPDATE error_groups SET resolved_at = 1, resolved_versions = '[]' WHERE project_id = ?")
		.bind(id)
		.run();
	await type("Show", "regressed");
	// The list from before the filter can say "Regressed" too, so wait for the one row the filter leaves.
	const rows = () => $$("table[aria-label='Error groups'] tbody tr");
	await until(() => rows().length === 1 && /Regressed/.test(text(rows()[0])), "the regressed group alone");
	await until(() => /has happened again/.test(text($(".errdetail"))), "the regression said in its detail");
	assert.match(lastRequest("/errors?"), /regressed=1/);
});

test("an error's stack leads to what that player did, step by step, as text", async () => {
	const { id, key } = await server<Created>("/api/games", { method: "POST", body: { name: "Players One" } });
	const hostile = "<img src=x onerror=alert(1)>";
	await ingest(key, "install-play1", [
		{ type: "session_start" },
		{ type: "progress", name: "level-1", status: "start" },
		{ type: "business", name: "coin_pack", value: 1.99, currency: "USD" },
		{ type: "error", name: hostile, detail: "<i>stack</i>\n    at spawn (game.js:1:2)" },
	]);
	await open(`#/g/${id}/errors`);
	await until(() => $(".errdetail pre"), "the stack");
	const link = $$(".errdetail a").find((a) => text(a) === "What this player did");
	assert.equal(link?.getAttribute("href"), `#/g/${id}/players/install-play1`);
	location.hash = link?.getAttribute("href") ?? "";
	await until(() => $$(".trail li").length === 4, "the player's steps");
	const steps = $$(".trail li").map(text);
	assert.match(steps[0], /started playing/);
	assert.match(steps[1], /started level-1/);
	assert.match(steps[2], /bought coin_pack \$1\.99/);
	assert.ok(steps[3].includes(`error: ${hostile}`), steps[3]);
	assert.match(steps[3], /<i>stack<\/i>/);
	assert.equal($("img", $(".main")), null, "no markup from the game became an element");
	assert.match(text($(".session summary")), /4 events.*1 error/);

	// The list of players seen last, and an id typed by hand.
	location.hash = `#/g/${id}/players`;
	const row = await until(() => $("table[aria-label='Players seen last'] tbody tr"), "the player");
	assert.match(text(row), /^install-play/);
	assert.ok(control("Open player")?.hasAttribute("disabled"), "no id yet");
	await type("Install id", "install-gone1");
	await click("Open player");
	await until(() => /knows no such install/.test(text($(".main .err"))), "nobody by that id");
});

test("a minified stack is read through the build's source maps, once they are added", async () => {
	const { id, key } = await server<Created>("/api/games", { method: "POST", body: { name: "Maps One" } });
	const sent = "Error: too strong\n    at s (https://game.test/assets/index-Ks-ZzjNn.js:1:9)";
	await ingest(key, "install-maps1", [{ type: "session_start" }, { type: "error", name: "too strong", detail: sent }]);
	await open(`#/g/${id}/errors`);
	const input = await until(() => field("Source maps"), "the way to add maps");
	assert.match(text($(".errdetail")), /No source map for index-Ks-ZzjNn\.js/);
	assert.equal(text($(".errdetail pre")), text({ textContent: sent } as PageElement), "as it came until then");

	const choose = async (name: string, content: string) => {
		Object.defineProperty(input, "files", { configurable: true, value: [new File([content], name)] });
		input.dispatchEvent(new win.Event("change", { bubbles: true }));
		await tick();
	};
	await choose("index-Ks-ZzjNn.js.map", "nope");
	await until(() => /index-Ks-ZzjNn\.js\.map is not a source map/.test(text($(".errdetail .err"))), "the refusal");
	// Column 9 (from 1) is the second part: line 42, column 7 of boss.ts.
	const map = {
		version: 3,
		sources: ["../../src/<b>boss.ts"],
		sourcesContent: ["secret code"],
		mappings: "AAAA,QAyCM",
	};
	await choose("index-Ks-ZzjNn.js.map", JSON.stringify(map));
	await until(() => /src\/<b>boss\.ts:42:7/.test(text($(".errdetail pre"))), "the place it was written at");
	assert.equal($("b", $(".errdetail pre")), null, "a map's text is text");
	assert.match(text($(".errdetail .assent")), /index-Ks-ZzjNn\.js:1:9/, "what was sent is still there");
	assert.equal(field("Source maps"), undefined, "nothing is missing any more");
	const kept = await server<Record<string, unknown>>(`/api/games/${id}/maps/index-Ks-ZzjNn.js.map`);
	assert.equal(kept.sourcesContent, undefined, "the source code stays at home");

	// The player's own page reads its stacks the same way.
	location.hash = `#/g/${id}/players/install-maps1`;
	await until(() => /src\/<b>boss\.ts:42:7/.test(text($(".trail pre"))), "the same place in the player's steps");
});

// --- integration health on the setup page

const GENERIC_FIX = "Update the SDK and compare the sample with what the SDK sends.";
const healthRequests = (id: string) => requests.filter((r) => r === `GET /api/games/${id}/health`).length;

test("Setup shows what arrived, a refusal with its reason, sample and fix, the SDK version and the last events", async () => {
	const { id, key } = await server<Created>("/api/games", { method: "POST", body: { name: "Health One" } });
	await ingest(key, "install-hlth1", [{ type: "session_start" }, { type: "design", name: "shop:open" }], "ts/0.9.0");
	await ingest(key, "install-hlth1", [{ type: "design", name: "<b>bad name</b>" }]);
	await ingest(key, "install-hlth2", [{ type: "error", name: "<img src=x onerror=alert(1)>", detail: "<i>stack</i>" }]);
	await open(`#/g/${id}/setup`);
	await until(() => /Set up Health One/.test(text($(".head"))), "the setup page");
	assert.equal(healthRequests(id), 0, "nothing is fetched while the card is closed");
	await click("Show health");
	await until(() => $(".health .steps"), "the checklist");

	const lines = $$(".health .steps li").map((li) => [text(li), li.className]);
	assert.deepEqual(
		lines.map(([t, c]) => [t.replace(/( ts\/| last seen| not seen).*/, ""), c]),
		[
			["Events", "done"],
			["Sessions", "done"],
			["Progress", ""],
			["Purchases", ""],
			["Errors", "done"],
			["SDK and version", "done"],
		],
	);
	assert.match(lines[0][0], /last seen \d+s ago/);
	assert.match(lines[2][0], /not seen yet/);
	assert.match(lines[5][0], /ts\/0\.9\.0, last seen/);

	const refusal = await until(() => $('.health [data-reason="bad name"]'), "the refusal");
	assert.match(text(refusal), /1 batch, latest/);
	assert.match(text($(".fix", refusal)), /letters, digits and _ \. : \/ - only/);
	const sample = $("pre", refusal);
	assert.match(text(sample), /<b>bad name<\/b>/, "the sample shows the offending event as text");
	assert.equal($("b", sample), null, "and is never parsed as HTML");

	assert.match(
		text($$(".health h3").find((h) => /SDK versions/.test(text(h)))?.parentElement),
		/ts\/0\.9\.0.*newer version/,
	);
	// The inspector: newest first, text only.
	const rows = $$(".health table.data tbody tr");
	assert.ok(rows.length >= 3);
	assert.match(text(rows[0]), /error.*<img src=x onerror=alert\(1\)>.*<i>stack<\/i>/);
	assert.equal($("img", $(".health")), null);
	assert.equal($("i", $(".health table")), null);
});

test("the SDK list marks every SDK's outdated versions, and only those", async () => {
	const { id } = await server<Created>("/api/games", { method: "POST", body: { name: "Health Versions" } });
	const day = new Date().toISOString().slice(0, 10);
	const ids = Object.entries(SDK_VERSIONS).flatMap(([sdk, version]) => [`${sdk}/0.0.9`, `${sdk}/${version}`]);
	for (const sdk of [...ids, "rust/99.0.0"])
		await env.DB.prepare("INSERT INTO ingest_health (project_id, day, reason, n) VALUES (?, ?, ?, 1)")
			.bind(id, day, `sdk:${sdk}`)
			.run();
	await open(`#/g/${id}/setup`);
	await until(() => /Set up Health Versions/.test(text($(".head"))), "the setup page");
	await click("Show health");
	const row = (sdk: string) => $$(".health b").find((b) => text(b) === sdk)?.parentElement;
	await until(() => row("rust/99.0.0"), "the SDK list");
	for (const [sdk, version] of Object.entries(SDK_VERSIONS)) {
		assert.ok(text(row(`${sdk}/0.0.9`)).includes(`a newer version is available (${version})`), sdk);
		assert.doesNotMatch(text(row(`${sdk}/${version}`)), /newer version/, `${sdk} is up to date`);
	}
	assert.doesNotMatch(text(row("rust/99.0.0")), /newer version/, "a game may be ahead of its Maywind");
});

test("every refusal reason the Worker counts has its own fix line, and an unknown one gets the general advice", async () => {
	const { id } = await server<Created>("/api/games", { method: "POST", body: { name: "Health Fixes" } });
	const reasons = [...REFUSAL_REASONS];
	const day = new Date().toISOString().slice(0, 10);
	for (const reason of [...reasons, "something new"])
		await env.DB.prepare("INSERT INTO ingest_health (project_id, day, reason, n, sample) VALUES (?, ?, ?, 2, NULL)")
			.bind(id, day, reason)
			.run();
	await open(`#/g/${id}/setup`);
	await until(() => /Set up Health Fixes/.test(text($(".head"))), "the setup page");
	await click("Show health");
	await until(() => $$(".health .refusal").length === reasons.length + 1, "every refusal");
	const fixes = new Set<string>();
	for (const reason of reasons) {
		const fix = text($(".fix", $(`.health [data-reason="${reason}"]`)));
		assert.ok(fix && fix !== GENERIC_FIX, `${reason} has a fix of its own`);
		fixes.add(fix);
	}
	assert.ok(fixes.size >= reasons.length - 3, "fix lines are not all the same");
	assert.equal(text($(".fix", $('.health [data-reason="something new"]'))), GENERIC_FIX);

	// The numbers in the advice are the Worker's own.
	const fixOf = (reason: string) => text($(".fix", $(`.health [data-reason="${reason}"]`)));
	assert.match(fixOf("old timestamp"), new RegExp(`${MAX_AGE_MS / 86400000} days`));
	assert.match(fixOf("too far in the future"), new RegExp(`${MAX_SKEW_MS / 3600000} hour`));
	assert.match(
		fixOf("rate limited"),
		new RegExp(`${EVENTS_RATE.limit.toLocaleString("en")} requests in ${EVENTS_RATE.period} seconds`),
	);
	assert.match(fixOf("bad name"), new RegExp(`up to ${NAME_MAX} characters`));
	assert.match(fixOf(`events must be 1-${MAX_EVENTS} items`), new RegExp(`${MAX_EVENTS}`));
	assert.match(fixOf(`ab: at most ${MAX_EXPERIMENTS} experiments`), new RegExp(`${MAX_EXPERIMENTS}`));
	// Every status of every type, from the contract: an ad's fail and an error's severities too.
	for (const [type, statuses] of Object.entries(STATUS)) {
		const listed = `${type} ${statuses.slice(0, -1).join(", ")} or ${statuses.at(-1)}`;
		assert.ok(fixOf("bad status").includes(listed), `${fixOf("bad status")} lists ${listed}`);
	}
});

test("the SDK list shows the busiest 20 and says how many more there were", async () => {
	const { id } = await server<Created>("/api/games", { method: "POST", body: { name: "Health Many" } });
	const day = new Date().toISOString().slice(0, 10);
	for (let i = 0; i < 23; i++)
		await env.DB.prepare("INSERT INTO ingest_health (project_id, day, reason, n) VALUES (?, ?, ?, ?)")
			.bind(id, day, `sdk:ts/1.0.${i}`, i + 1)
			.run();
	await open(`#/g/${id}/setup`);
	await until(() => /Set up Health Many/.test(text($(".head"))), "the setup page");
	await click("Show health");
	const card = await until(
		() => $$(".health h3").find((h) => /SDK versions/.test(text(h)))?.parentElement,
		"the SDK list",
	);
	assert.equal($$("b", card).filter((b) => text(b).startsWith("ts/1.0.")).length, 20);
	assert.match(text(card), /and 3 more/);
});

test("useApi keeps the previous data, as stale, when only the query changes", async () => {
	const g = await server<Created>("/api/games", { method: "POST", body: { name: "Query Only" } });
	await ingest(g.key, `install-${g.id}`, [{ type: "design", name: "kept:event" }]);
	await mount((_c, h) => h("div", null));
	const parts = charts;
	const root = appRoot();
	const { h, render } = preact;
	const shown: [query: string, firstEvent: string | null, stale: boolean][] = [];
	const Probe = ({ query }: { query: string }) => {
		const r = parts.useApi(`/games/${g.id}/health?${query}`) as {
			data: { events: { name: string }[] } | null;
			stale: boolean;
		};
		shown.push([query, r.data?.events[0]?.name ?? null, r.stale]);
		return null;
	};
	render(h(Probe, { query: "a=1" }), root);
	await until(() => shown.some(([q, n]) => q === "a=1" && n === "kept:event"), "the first report");
	// Hold the second request back, so the render in between is certain to happen.
	const fetchNow = globalThis.fetch;
	let release: () => void = () => {};
	const held = new Promise<void>((r) => {
		release = r;
	});
	const slow: typeof fetch = async (input, init) => {
		if ((input instanceof Request ? input.url : String(input)).includes("a=2")) await held;
		return fetchNow(input, init);
	};
	Object.assign(globalThis, { fetch: slow });
	render(h(Probe, { query: "a=2" }), root);
	await until(() => shown.some(([q, n, st]) => q === "a=2" && n === "kept:event" && st), "the old data, stale");
	Object.assign(globalThis, { fetch: fetchNow });
	release();
	await until(() => shown.some(([q, n, st]) => q === "a=2" && n === "kept:event" && !st), "the second report");
	assert.ok(
		shown.some(([q, n, st]) => q === "a=2" && n === "kept:event" && st),
		"between the two, the old data showed as stale",
	);
});

test("useApi never shows the data of the path it had before", async () => {
	const one = await server<Created>("/api/games", { method: "POST", body: { name: "Switch One" } });
	const two = await server<Created>("/api/games", { method: "POST", body: { name: "Switch Two" } });
	for (const [g, name] of [
		[one, "only:in:one"],
		[two, "only:in:two"],
	] as const)
		await ingest(g.key, `install-${g.id}`, [{ type: "design", name }]);
	await mount((_c, h) => h("div", null));
	const parts = charts;
	const root = appRoot();
	const { h, render } = preact;
	const shown: [path: string, firstEvent: string][] = []; // every render: the game asked for, and what the hook gave
	const Probe = ({ game }: { game: string }) => {
		const { data } = parts.useApi(`/games/${game}/health`) as { data: { events: { name: string }[] } | null };
		shown.push([game, data?.events[0]?.name ?? "nothing"]);
		return null;
	};
	render(h(Probe, { game: one.id }), root);
	await until(() => shown.some(([g, n]) => g === one.id && n === "only:in:one"), "the first game's report");
	render(h(Probe, { game: two.id }), root);
	await until(() => shown.some(([g, n]) => g === two.id && n === "only:in:two"), "the second game's report");
	assert.deepEqual(
		shown.filter(([g, n]) => g === two.id && n === "only:in:one"),
		[],
		"the second game's path never showed the first game's data",
	);
});

test("the event inspector refreshes every 5 seconds while the card is open, and stops when it closes or the tab hides", async (t) => {
	const { id, key } = await server<Created>("/api/games", { method: "POST", body: { name: "Health Live" } });
	await ingest(key, "install-live-a", [{ type: "design", name: "first:event" }]);
	await open(`#/g/${id}/setup`);
	await until(() => /Set up Health Live/.test(text($(".head"))), "the setup page");
	t.mock.timers.enable({ apis: ["setInterval"] });
	await click("Show health");
	await until(() => $$(".health table.data tbody tr").some((r) => /first:event/.test(text(r))), "the first event");
	const asked = healthRequests(id);
	assert.equal(asked, 1);

	await ingest(key, "install-live-b", [{ type: "design", name: "second:event" }]);
	t.mock.timers.tick(5000);
	await until(() => $$(".health table.data tbody tr").some((r) => /second:event/.test(text(r))), "the refreshed table");
	assert.equal(healthRequests(id), asked + 1);

	// A hidden tab stops asking, and asks again at once when it is shown.
	const hide = (hidden: boolean) => {
		Object.defineProperty(win.document, "hidden", { configurable: true, value: hidden });
		win.document.dispatchEvent(new win.Event("visibilitychange"));
	};
	hide(true);
	await tick();
	t.mock.timers.tick(20000);
	await tick();
	assert.equal(healthRequests(id), asked + 1, "nothing while hidden");
	hide(false);
	await until(() => healthRequests(id) === asked + 2, "a refresh when shown again");

	// Closing the card stops it.
	await click("Hide health");
	await tick();
	t.mock.timers.tick(20000);
	await tick();
	assert.equal(healthRequests(id), asked + 2, "nothing while closed");
	assert.equal($(".health table"), null);
	t.mock.timers.reset();
});

// --- getting around

test("the command palette finds pages, dashboards, metrics and games, and Enter goes there", async () => {
	await open("#/g/demo/overview");
	await loaded("Daily players");
	const press = (key: string, init = {}) => {
		win.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, ...init }));
		return tick();
	};
	await press("k", { metaKey: true });
	const palette = await until(() => $(".palette"), "the palette");
	assert.ok(win.document.activeElement === $("input", palette), "typing goes straight into the search box");
	const options = () => $$("[role=option]", palette).map((o) => text(o));
	assert.deepEqual(options().slice(0, 3), ["OverviewPage", "LivePage", "EngagementDashboard"]);
	await type("Go to a dashboard, a game, a metric…", "paper game", palette);
	assert.deepEqual(options(), ["Paper Kites (demo)Game"], "every word must match, across the name and its kind");
	await type("Go to a dashboard, a game, a metric…", "day 7", palette);
	assert.deepEqual(options(), ["Day 7 retentionMetric in Retention"]);
	await type("Go to a dashboard, a game, a metric…", "zzzz", palette);
	assert.match(text(palette), /Nothing matches/);
	await type("Go to a dashboard, a game, a metric…", "retention", palette);
	const input = $("input", palette);
	const keyIn = (key: string) => {
		input?.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true }));
		return tick();
	};
	assert.equal($("[aria-selected=true]", palette)?.textContent, "RetentionDashboard");
	await keyIn("ArrowDown");
	await keyIn("ArrowUp");
	await keyIn("Enter");
	await until(() => location.hash === "#/g/demo/d/retention", "the retention dashboard");
	assert.equal($(".palette"), null, "the palette closes");
	await loaded("Retention by first day");
	assert.ok($$("table.cohort tbody tr").length > 5, "the cohort table has a row per first day");

	await press("k", { ctrlKey: true });
	await until(() => $(".palette"), "the palette again");
	$("input", $(".palette"))?.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	await until(() => !$(".palette"), "it to close on Escape");
});

test("the sidebar switches games and marks the current page; the theme toggle is remembered", async () => {
	const { id } = await server<Created>("/api/games", { method: "POST", body: { name: "Second Game" } });
	await open("#/g/demo/d/retention");
	await until(() => text($(".gamepick")) === "Paper Kites (demo)", "the game's name");
	await until(() => text($(".side [aria-current=page]")) === "Retention", "the current dashboard, marked");
	$(".gamepick")?.click();
	await click("Second Game", await until(() => $(".menu"), "the game menu"));
	await until(() => location.hash === `#/g/${id}/overview`, "the other game");
	await until(() => /Waiting for the first player/.test(text($(".hero"))), "its empty overview");
	assert.ok(control("Set up the SDK", $(".hero")));
	assert.equal($(".menu"), null, "the menu closes");

	assert.equal(document.documentElement.dataset.theme ?? "light", "light");
	await click("Dark theme");
	assert.equal(document.documentElement.dataset.theme, "dark");
	assert.equal(localStorage.getItem("mw_theme"), "dark");
	await click("Light theme");
	assert.equal(document.documentElement.dataset.theme, "light");
	await server(`/api/games/${id}`, { method: "DELETE", body: { confirm: "Second Game" } });
});

// --- segments

type SavedSegment = { id: string; name: string; def: unknown };
const platformSegment = (id: string, name: string, op: "is" | "is_not") =>
	server(`/api/games/demo/segments/${id}`, {
		method: "PUT",
		body: { name, def: { match: "all", rules: [{ kind: "attr", attr: "platform", op, values: ["windows"] }] } },
	});
const savedSegments = async () => (await server<{ segments: SavedSegment[] }>("/api/games/demo/segments")).segments;
const queryOf = (request: string) => new URLSearchParams(request.split("?")[1]);

test("compare two segments on day-1 retention shows two named series", async (t) => {
	await platformSegment("on_windows", "On Windows", "is");
	await platformSegment("elsewhere", "Elsewhere", "is_not");
	t.after(async () => {
		for (const id of ["on_windows", "elsewhere"]) await server(`/api/games/demo/segments/${id}`, { method: "DELETE" });
	});
	await open("#/g/demo/d/retention");
	await loaded("Day 1 retention");
	await check("Compare segments", true);
	await check("On Windows", true);
	await check("Elsewhere", true);
	const d1 = await until(() => {
		const w = widget("Day 1 retention");
		return w && $$(".legend span", w).length === 2 ? w : null;
	}, "two series on day-1 retention");
	assert.deepEqual($$(".legend span", d1).map(text).sort(), ["Elsewhere", "On Windows"], "each named by its segment");
	const drawn = await until(() => $(".wbody svg", d1), "the chart drawn");
	assert.equal($$('path:not([fill="none"])', drawn).length, 0, "lines side by side, with no area under one of them");
	assert.equal($$('path[fill="none"]', drawn).length, 2, "one line per segment");
	// A chart with a breakdown has a line per platform already: comparing leaves it as it is.
	const byPlatform = await loaded("Retention curve by platform");
	await until(() => $$(".legend span", byPlatform).length > 2, "the platform lines");
	const platforms = $$(".legend span", byPlatform).map(text);
	assert.ok(platforms.includes("windows") && !platforms.includes("On Windows"), platforms.join());
	assert.ok(
		requests
			.filter((r) => r.includes("/metrics/retention_curve?") && r.includes("dim=platform"))
			.every((r) => !queryOf(r).get("segment")),
		"it is not asked once per segment",
	);
	const asked = requests.filter((r) => r.includes("/metrics/d1?")).map((r) => queryOf(r).get("segment"));
	assert.ok(asked.includes("on_windows") && asked.includes("elsewhere"), asked.join());

	// Each series is that segment's own answer from the API.
	await click("Show as a table", d1);
	await until(() => $("table.data", d1), "the table");
	assert.deepEqual($$("th", d1).map(text), ["Day", "On Windows", "Elsewhere"]);
	const { from, to } = Object.fromEntries(queryOf(lastRequest("/metrics/d1?")));
	const onWindows = await server<SeriesResult>(`/api/games/demo/metrics/d1?from=${from}&to=${to}&segment=on_windows`);
	const latest = onWindows.series[0].values.at(-1) ?? null;
	assert.equal(text($$("tbody tr", d1)[0].children[1]), fmt(latest, "percent"));

	// Turning comparing off goes back to one series.
	await check("Compare segments", false);
	await until(() => $$(".legend span", widget("Day 1 retention")).length === 0, "one series again");
	assert.equal(field("On Windows"), undefined, "the segments to compare are hidden");

	// The picker narrows every chart and the headlines to one segment.
	location.hash = "#/g/demo/overview";
	await loaded("Daily players");
	await type("Segment", "on_windows");
	await until(() => queryOf(lastRequest("/summary")).get("segment") === "on_windows", "the overview narrowed");
	await until(() => queryOf(lastRequest("/metrics/dau?")).get("segment") === "on_windows", "the charts narrowed");
});

test("comparing takes at most four segments, and two with the same name stay two series", async (t) => {
	await platformSegment("twin_a", "Twin", "is");
	await platformSegment("twin_b", "Twin", "is_not");
	for (const n of [3, 4, 5]) await platformSegment(`zeta_${n}`, `Zeta ${n}`, "is");
	t.after(async () => {
		for (const id of ["twin_a", "twin_b", "zeta_3", "zeta_4", "zeta_5"])
			await server(`/api/games/demo/segments/${id}`, { method: "DELETE" });
	});
	await open("#/g/demo/d/retention");
	await loaded("Day 1 retention");
	await check("Compare segments", true);
	const boxes = () => $$('[aria-label^="Segments to compare"] input') as PageInput[];
	await until(() => boxes().length === 5, "a checkbox per segment");
	const toggle = async (box: PageInput, on: boolean) => {
		box.checked = on;
		box.dispatchEvent(new win.Event("change", { bubbles: true }));
		await tick();
	};
	for (const box of boxes().slice(0, 4)) await toggle(box, true);
	assert.deepEqual(
		boxes().map((b) => b.disabled),
		[false, false, false, false, true],
		"a fifth can't be added while four are compared",
	);
	await until(() => $$(".legend span", widget("Day 1 retention")).length === 4, "four series");
	for (const box of boxes().slice(2, 4)) await toggle(box, false);
	assert.equal(boxes()[4].disabled, false, "and can again once one is taken out");

	// The two Twins (Windows, and everyone else) keep their own numbers, though they share a name.
	const d1 = await until(() => {
		const w = widget("Day 1 retention");
		return w && $$(".legend span", w).length === 2 ? w : null;
	}, "the two Twins");
	assert.deepEqual($$(".legend span", d1).map(text), ["Twin", "Twin"]);
	await click("Show as a table", d1);
	await until(() => $("table.data", d1), "the table");
	assert.deepEqual($$("th", d1).map(text), ["Day", "Twin", "Twin"]);
	const column = (k: number) => $$("tbody tr", d1).map((r) => text(r.children[k]));
	assert.notDeepEqual(column(1), column(2), "each column is its own segment's");
});

test("the Segments page builds a segment rule by rule, counts its installs live, and saves it", async () => {
	await open("#/g/demo/segments");
	await until(() => text($(".head h1")) === "Segments", "the Segments page");
	await click("New segment");
	await type("Segment name", "Kite fliers");
	const rule = (n: number) => until(() => $(`[aria-label="Rule ${n}"]`), `rule ${n}`);
	await type("Values", "windows, linux", await rule(1));
	await click("Add a rule");
	await type("Kind", "first_seen", await rule(2));
	await type("Within days", "60", await rule(2));
	await click("Add a rule");
	await type("Kind", "did", await rule(3));
	await type("Event type", "progress", await rule(3));
	await type("Event name", "level-*", await rule(3));
	await type("Status", "complete", await rule(3));
	await type("At least", "2", await rule(3));
	await type("Within days", "30", await rule(3));
	await click("Add a rule");
	await type("Kind", "did_not", await rule(4));
	await type("Event type", "error", await rule(4));
	await click("Add a rule");
	await type("Kind", "spent", await rule(5));
	assert.match(
		text(await rule(5)),
		/added up as they are, without conversion/,
		"R3-12: no currency means no conversion",
	);
	await type("Comparison", "<", await rule(5));
	await type("Amount", "5", await rule(5));
	await type("Currency", "USD", await rule(5));
	await click("Add a rule");
	await type("Kind", "field", await rule(6));
	await type("Event type", "design", await rule(6));
	await type("Event name", "shop:open", await rule(6));
	await type("Field", "tab", await rule(6));
	await type("Value", "coins", await rule(6));
	await click("Add a rule");
	await click("Remove rule", await rule(7));
	await until(() => !$('[aria-label="Rule 7"]'), "the seventh rule gone");
	await type("Match", "any");
	assert.match(text($(".rules")), /counted back from the last day of the chart's period/i, "R3-12: within days");
	// R3-25: a rule that reads events and has no within days still looks back only so far, and says how far.
	for (const n of [4, 5, 6])
		assert.match(text(await rule(n)), /365 days before the last day of the chart's period/, `rule ${n}'s lookback`);

	const def = {
		match: "any",
		rules: [
			{ kind: "attr", attr: "platform", op: "is", values: ["windows", "linux"] },
			{ kind: "first_seen", within_days: 60 },
			{ kind: "did", event: { type: "progress", name: "level-*", status: "complete" }, min: 2, within_days: 30 },
			{ kind: "did_not", event: { type: "error" } },
			{ kind: "spent", op: "<", amount: 5, currency: "USD" },
			{ kind: "field", event: { type: "design", name: "shop:open" }, field: "tab", op: "=", value: "coins" },
		],
	};
	// The count asks the Worker about the rules on screen, and shows its answer.
	const asked = await until(() => {
		const seg = queryOf(lastRequest("/segment-count?")).get("seg");
		// until() treats a failed assertion as "not yet".
		assert.deepEqual(JSON.parse(seg ?? "null"), def);
		return seg;
	}, "a count for every rule");
	const { installs } = await server<{ installs: number }>(
		`/api/games/demo/segment-count?seg=${encodeURIComponent(asked)}`,
	);
	await until(() => text($(".segcount")).startsWith(`${fmt(installs, "count")} players`), "the live count");

	// A rule the Worker can't use says why instead of counting.
	await type("Field", "no spaces", await rule(6));
	await until(() => /field must be a field name/.test(text($(".segcount"))), "the reason");
	await type("Field", "tab", await rule(6));

	await click("Save segment");
	await until(() => lastRequest("PUT /api/games/demo/segments/kite_fliers"), "the save");
	await until(() => !(control("Save segment") as PageButton | undefined)?.disabled, "the save to finish");
	const saved = (await savedSegments()).find((s) => s.id === "kite_fliers");
	assert.deepEqual(saved?.def, def);
	assert.equal(saved?.name, "Kite fliers");

	await click("Delete");
	await until(() => /No saved segments yet/.test(text($(".main"))), "an empty list");
	assert.ok(!(await savedSegments()).some((s) => s.id === "kite_fliers"));

	// A game without segments is offered the one that leaves bots out, ready to save.
	await click("Start with players who stayed 10 seconds");
	assert.match(text(await rule(1)), /from its start to its end or last error/);
	const stayed = { match: "all", rules: [{ kind: "played", op: ">=", seconds: 10 }] };
	await until(() => {
		const seg = queryOf(lastRequest("/segment-count?")).get("seg");
		assert.deepEqual(JSON.parse(seg ?? "null"), stayed);
		return true;
	}, "its count");
	await type("Seconds", "30", await rule(1));
	await click("Save segment");
	await until(() => lastRequest("PUT /api/games/demo/segments/stayed_10_seconds"), "the save");
	await until(() => !(control("Save segment") as PageButton | undefined)?.disabled, "the save to finish");
	const kept = (await savedSegments()).find((s) => s.id === "stayed_10_seconds");
	assert.deepEqual(kept?.def, { match: "all", rules: [{ kind: "played", op: ">=", seconds: 30 }] });
	await server("/api/games/demo/segments/stayed_10_seconds", { method: "DELETE" });
});

test("a widget whose segment was deleted says so and shows all installs", async (t) => {
	await platformSegment("short_lived", "Short-lived", "is");
	await server("/api/games/demo/dashboards/segmented", {
		method: "PUT",
		body: { name: "Segmented", layout: [{ metric: "dau", segment: "short_lived" }] },
	});
	t.after(async () => {
		await server("/api/games/demo/dashboards/segmented", { method: "DELETE" });
	});
	await open("#/g/demo/d/segmented");
	const w = await loaded("Daily players");
	await until(() => queryOf(lastRequest("/metrics/dau?")).get("segment") === "short_lived", "the widget's segment");
	assert.match(text(w), /Only players in Short-lived/);

	await server("/api/games/demo/segments/short_lived", { method: "DELETE" });
	await open("#/g/demo/d/segmented");
	const gone = await loaded("Daily players");
	await until(() => /segment deleted/i.test(text(gone)), "the note");
	assert.equal(queryOf(lastRequest("/metrics/dau?")).get("segment"), null, "it runs unsegmented");
	const all = await server<SeriesResult>(`/api/games/demo/metrics/dau?${lastRequest("/metrics/dau?").split("?")[1]}`);
	assert.equal(text($(".big", gone)), `${fmt(all.total, "count")}avg per day`);
});

// --- funnels

type SavedFunnel = { id: string; name: string; def: unknown };
type FunnelRow = Record<string, string | number | null>;
const savedFunnels = async () => (await server<{ funnels: SavedFunnel[] }>("/api/games/demo/funnels")).funnels;

test("the Funnels page builds a funnel step by step, saves it, and shows each step's conversion and time", async () => {
	await open("#/g/demo/funnels");
	await until(() => text($(".head h1")) === "Funnels", "the Funnels page");
	await click("New funnel");
	await type("Funnel name", "Tutorial to shop");
	const step = (n: number) => until(() => $(`[aria-label="Step ${n}"]`), `step ${n}`);
	await type("Event type", "design", await step(1));
	await type("Event name", "tutorial:*", await step(1));
	await type("Event type", "design", await step(2));
	await type("Event name", "shop:open", await step(2));
	assert.ok(
		$$("datalist option", await step(2)).some((o) => o.getAttribute("value") === "shop:buy"),
		"the game's own event names are offered",
	);
	await click("Add a step");
	await type("Event type", "business", await step(3));
	await click("Add a step");
	await click("Remove step", await step(4));
	await until(() => !$('[aria-label="Step 4"]'), "the fourth step gone");
	await type("Window in hours", "72");
	assert.match(text($(".main")), /Save the funnel to see its result/);

	await click("Save funnel");
	await until(() => lastRequest("PUT /api/games/demo/funnels/tutorial_to_shop"), "the save");
	const saved = (await savedFunnels()).find((f) => f.id === "tutorial_to_shop");
	assert.equal(saved?.name, "Tutorial to shop");
	assert.deepEqual(saved?.def, {
		steps: [{ type: "design", name: "tutorial:*" }, { type: "design", name: "shop:open" }, { type: "business" }],
		window_hours: 72,
	});

	// One bar per step, each saying what the API says.
	const bars = await until(() => {
		const b = $$(".fbars li");
		return b.length === 3 ? b : null;
	}, "a bar per step");
	const asked = lastRequest("/metrics/custom_funnel?");
	assert.equal(queryOf(asked).get("funnel"), "tutorial_to_shop");
	const result = await server<{ rows: FunnelRow[] }>(`/api/games/demo/metrics/custom_funnel?${asked.split("?")[1]}`);
	const [first, second] = result.rows;
	assert.ok(Number(first.installs) > 0, "the demo's players finish the tutorial");
	assert.ok(text(bars[0]).startsWith("1. tutorial:*"), text(bars[0]));
	assert.ok(text(bars[0]).includes(`${fmt(Number(first.installs), "count")} players`), text(bars[0]));
	assert.ok(!text(bars[0]).includes("previous step"), "the first step has no step before it");
	const shown = text(bars[1]);
	for (const part of [
		`${fmt(Number(second.installs), "count")} players`,
		`${fmt(Number(second.of_first), "percent")} converted`,
		`${fmt(Number(second.of_previous), "percent")} from previous step`,
		`median ${fmt(second.median_seconds as number | null, "seconds")} from previous step`,
	])
		assert.ok(shown.includes(part), `"${part}" in "${shown}"`);

	// By platform: a set of bars per platform, as the API orders them.
	await type("Breakdown", "platform");
	await until(
		() => queryOf(lastRequest("/metrics/custom_funnel?")).get("dim") === "platform",
		"the breakdown asked for",
	);
	const byPlatform = await server<{ rows: FunnelRow[] }>(
		`/api/games/demo/metrics/custom_funnel?${lastRequest("/metrics/custom_funnel?").split("?")[1]}`,
	);
	const platforms = [...new Set(byPlatform.rows.map((r) => String(r.platform)))];
	await until(() => $$(".fgroup h3").map(text).join() === platforms.join(), "a set of bars per platform");
	assert.equal($$(".fbars li").length, platforms.length * 3);

	// The same numbers as a table.
	await click("Show as a table");
	await until(() => $(".funnelresult table.data"), "the table");
	assert.deepEqual($$(".funnelresult th").map(text), [
		"Platform",
		"Step",
		"Players",
		"Converted",
		"From previous step",
		"Median time from previous step",
	]);

	// Editing the steps hides the result until it is saved again.
	await type("Window in hours", "24");
	await until(() => /Save the funnel to see its new result/.test(text($(".main"))), "the stale result hidden");
	await click("Delete");
	await until(() => /No saved funnels yet/.test(text($(".main"))), "an empty list");
	assert.ok(!(await savedFunnels()).some((f) => f.id === "tutorial_to_shop"));
});

test("a step the Worker can't use is refused with its fix, and nothing is saved", async () => {
	await open("#/g/demo/funnels");
	await until(() => text($(".head h1")) === "Funnels", "the Funnels page");
	await click("New funnel");
	await type("Funnel name", "Broken");
	await type("Event name", "no spaces", await until(() => $('[aria-label="Step 1"]'), "step 1"));
	await click("Save funnel");
	await until(() => /Step 1: event name must be/.test(text($(".err"))), "the reason");
	assert.ok(!(await savedFunnels()).some((f) => f.id === "broken"));
});

// --- the public demo

test("on the public demo's address the app opens without signing in and shows canned data, asking the Worker for nothing else", async () => {
	const usual = env;
	// The test browser's own address is the demo's, and the database fails on any use: every number on screen
	// has to come from the canned files.
	const untouchable = {
		prepare() {
			throw new Error("the demo reached the database");
		},
	};
	env = { ...env, DEMO_HOST: "x", DB: untouchable as unknown as D1Database };
	try {
		await open("#/", { signedIn: false, shows: ".shell" });
		await until(() => location.hash === "#/g/demo/overview", "the demo game's overview");
		const dau = await loaded("Daily players");
		assert.match(text($(".note")), /public demo.*made-up data.*Nothing here can be changed/);
		assert.match(text($(".hero h2")), /\w/, "a headline finding");
		assert.match(text($(".big", dau)), /^[\d.,K]+avg per day$/);
		const side = text($(".side"));
		assert.match(side, /Paper Kites \(demo\).*Overview.*Live.*Engagement.*Retention/);
		for (const gone of [
			"Team",
			"Tokens",
			"Audit",
			"Sign out",
			"New dashboard",
			"Arrange",
			"Setup",
			"Remote config",
			"A/B tests",
			"All games",
			"Ask the agent",
		])
			assert.ok(!side.includes(gone), `the sidebar offers no "${gone}"`);
		win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "j", metaKey: true, bubbles: true }));
		await tick();
		assert.equal($("[role=dialog][aria-label='Ask the agent']"), null, "no shortcut either");
		assert.equal(control("Ask about this"), undefined, "no links on the findings or charts");
		assert.ok($(".gamepick") === null, "there is one game, so nothing to switch to");

		// The filters it has answers for work; the others are not offered.
		const filters = $(".filters");
		for (const gone of ["From", "To", "Version", "Country", "Source"])
			assert.ok(field(gone, filters) === undefined, `no "${gone}" filter`);
		const month = text($$(".kpi b")[0]);
		await click("7 days");
		await until(() => files.includes("/demo-data/7-all.json"), "the week's answers");
		await until(() => text($$(".kpi b")[0]) !== month, "a week's figure in place of a month's");
		await type("Platform", "ios");
		await until(() => files.includes("/demo-data/7-ios.json"), "iOS answers");
		await loaded("Daily players");
		const compare = await until(() => $(".switch input") as PageInput | null, "the compare switch");
		compare.checked = true;
		compare.dispatchEvent(new win.Event("change", { bubbles: true }));
		await until(() => $$(".kpi .delta").length > 0, "the change against the week before");
		assert.ok(!/no data for this view/.test(text($(".main"))), "every chart on the page has an answer");

		await click("Retention", $(".side"));
		await loaded("Retention by first day");
		assert.ok(control("Duplicate to customise") === undefined, "a dashboard cannot be copied");
		for (const gone of ["Share link…", "Save as template", "New from template"])
			assert.ok(control(gone) === undefined, `no "${gone}"`);
		await click("Live", $(".side"));
		await until(() => text($(".head h1")) === "Live", "the Live page");
		await until(() => /playing|started|finished|completed|level/i.test(text($(".main"))), "players on the Live page");
		assert.ok(control("Send demo players") === undefined, "no players can be added");

		for (const page of ["team", "tokens", "audit"]) {
			location.hash = `#/${page}`;
			await until(() => location.hash === "#/g/demo/overview", "hidden account page redirects");
		}
		// Pages that change things, and other games, are not there.
		location.hash = "#/g/demo/setup";
		await until(() => /Page not found/.test(text($(".main"))), "no setup page");
		location.hash = "#/g/demo/config";
		await until(() => /Page not found/.test(text($(".main"))), "no remote config page");
		location.hash = "#/g/some-other-game/overview";
		await until(() => location.hash === "#/g/demo/overview", "back at the demo game");
		location.hash = "#/";
		await until(() => location.hash === "#/g/demo/overview", "no games list either");
		await loaded("Daily players"); // let the page finish loading before the test moves on and ends
		await loaded("Version adoption");
		await settled();

		// The command palette goes to pages and dashboards only.
		win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
		const palette = await until(() => $(".palette"), "the palette");
		const offered = $$("[role=option]", palette).map((o) => text(o));
		assert.ok(offered.includes("OverviewPage") && offered.includes("RetentionDashboard"), offered.join(" | "));
		for (const gone of ["Sign out", "New dashboard", "Set up the SDK", "Remote config", "A/B tests", "All games"])
			assert.ok(!offered.some((o) => o.startsWith(gone)), `the palette offers no "${gone}"`);

		assert.deepEqual([...new Set(requests)], ["GET /api/me"], "the Worker is asked one thing: is this the demo?");
		assert.ok(files.includes("/demo-data/index.json") && files.includes("/demo-data/30-all.json"));
	} finally {
		env = usual;
	}
});

test("on the public demo the segment picker, comparing segments and the Segments page answer from canned files", async () => {
	const usual = env;
	const untouchable = {
		prepare() {
			throw new Error("the demo reached the database");
		},
	};
	env = { ...env, DEMO_HOST: "x", DB: untouchable as unknown as D1Database };
	try {
		await open("#/", { signedIn: false, shows: ".shell" });
		await until(() => location.hash === "#/g/demo/overview", "the demo game's overview");
		await loaded("Daily players");
		await type("Platform", "ios");
		await type("Segment", "payers");
		await until(() => files.includes("/demo-data/30-segment-payers.json"), "the payers' answers");
		assert.equal(field("Platform")?.value, "", "the demo has answers for a segment or a platform, one at a time");
		await loaded("Daily players");
		await check("Compare segments", true);
		await check("Payers", true);
		await check("Beat level 6", true);
		await until(() => {
			const w = widget("Daily players");
			return w && $$(".legend span", w).length === 2 ? w : null;
		}, "a series for each segment");
		await until(() => files.includes("/demo-data/30-segment-beat_level_6.json"), "the other segment's answers");
		assert.ok(!/no data for this view/.test(text($(".main"))), "every chart on the page has an answer");

		await click("Segments", $(".side"));
		await until(() => text($(".head h1")) === "Segments", "the Segments page");
		await until(() => /^[\d,]+ players/.test(text($(".segcount"))), "the canned count");
		assert.equal(control("New segment"), undefined, "nothing can be added");
		assert.equal(control("Save segment"), undefined, "or saved");
		assert.ok(field("Segment name")?.disabled, "the rules are shown, not edited");
		assert.deepEqual([...new Set(requests)], ["GET /api/me"], "the Worker is asked nothing else");
	} finally {
		env = usual;
	}
});

test("on the public demo the Funnels page answers from canned files", async () => {
	const usual = env;
	const untouchable = {
		prepare() {
			throw new Error("the demo reached the database");
		},
	};
	env = { ...env, DEMO_HOST: "x", DB: untouchable as unknown as D1Database };
	try {
		await open("#/", { signedIn: false, shows: ".shell" });
		await until(() => location.hash === "#/g/demo/overview", "the demo game's overview");
		await loaded("Daily players");
		await click("Funnels", $(".side"));
		await until(() => text($(".head h1")) === "Funnels", "the Funnels page");
		await until(() => $$(".fbars li").length >= 2, "the canned funnel's bars");
		assert.match(text($(".fbars li")), /players/);
		assert.equal(control("New funnel"), undefined, "nothing can be added");
		assert.equal(control("Save funnel"), undefined, "or saved");
		assert.ok(field("Funnel name")?.disabled, "the steps are shown, not edited");
		await type("Breakdown", "platform");
		await until(() => $$(".fgroup h3").length > 1, "a set of bars per platform");
		await type("Platform", "ios");
		await until(() => files.includes("/demo-data/30-ios.json"), "iOS answers");
		await until(() => $$(".fgroup h3").map(text).join() === "ios", "the iOS bars");
		await click("7 days");
		await until(() => files.includes("/demo-data/7-ios.json"), "the week's answers");
		await until(() => $$(".fbars li").length >= 2, "the week's bars");
		assert.ok(!/no data for this view/.test(text($(".main"))), "every view on the page has an answer");
		assert.deepEqual([...new Set(requests)], ["GET /api/me"], "the Worker is asked nothing else");
	} finally {
		env = usual;
	}
});

// --- the chart components on their own

async function mount(render: (c: typeof charts, h: typeof preact.h) => ComponentChild) {
	openBrowser();
	jar = session;
	preact = await import("preact");
	charts = await import(pathToFileURL(`${OUT}/parts.mjs`).href);
	preact.render(render(charts, preact.h), appRoot());
	await settled();
	return win.document.getElementById("app") as PageElement;
}

test("TimeChart: axis, gaps, bars, flags and what happens with nothing to draw", async () => {
	const x = ["2026-12-01", "2026-12-02", "2026-12-03"];
	const root = await mount((c, h) =>
		h(
			"div",
			null,
			h(
				"div",
				{ id: "line" },
				h(c.TimeChart, {
					x,
					unit: "percent",
					label: "Win rate",
					series: [{ key: "Win rate", values: [60, null, 80] }],
					flags: [
						{ i: 1, label: "1.1.0", notes: ["New version: 1.1.0", "Config version 7: <b>Slower</b>"] },
						{ i: 2, label: "config 8", notes: ["Config version 8"] },
					],
				}),
			),
			h(
				"div",
				{ id: "crowded" },
				h(c.TimeChart, {
					x: Array.from({ length: 300 }, (_, i) => i),
					xLabel: ((v: number) => `Day ${v}`) as never,
					unit: "count",
					label: "Crowded",
					series: [{ key: "Crowded", values: Array.from({ length: 300 }, () => 1) }],
					flags: [
						{ i: 150, label: "2.0", notes: [] },
						{ i: 149, label: "config 1", notes: [] },
						{ i: 151, label: "config 2", notes: [] },
					],
				}),
			),
			h(
				"div",
				{ id: "bars" },
				h(c.TimeChart, {
					x,
					unit: "count",
					kind: "bar",
					label: "Players",
					series: [
						{ key: "web", values: [3, 0, 5] },
						{ key: "ios", values: [1, 2, 0] },
					],
				}),
			),
			h(
				"div",
				{ id: "one" },
				h(c.TimeChart, {
					x: ["2026-12-03"],
					unit: "money",
					currency: "EUR",
					label: "Revenue",
					series: [{ key: "Revenue", values: [12] }],
				}),
			),
			h(
				"div",
				{ id: "flat" },
				h(c.TimeChart, { x, unit: "count", label: "Nothing", series: [{ key: "Nothing", values: [0, 0, 0] }] }),
			),
		),
	);
	const line = $("#line", root);
	assert.deepEqual(
		$$("svg > g > text", line).slice(0, 5).map(text),
		["0%", "25%", "50%", "75%", "100%"],
		"a rate's axis runs to 100%",
	);
	assert.match(
		$("path[stroke]", line)?.getAttribute("d") ?? "",
		/^M[\d.]+,[\d.]+M[\d.]+,[\d.]+$/,
		"a missing day breaks the line instead of drawing through zero",
	);
	assert.equal(text($(".flag text", line)), "1.1.0");
	assert.equal($$(".flag text", line)[1].getAttribute("text-anchor"), "end", "a label at the right edge stays inside");
	const crowded = $("#crowded", root);
	assert.equal($$(".flag line", crowded).length, 3);
	assert.deepEqual(
		$$(".flag text", crowded).map(text),
		["2.0"],
		"labels that would overlap an earlier one are left out",
	);
	assert.equal($("svg", line)?.getAttribute("role"), "img");
	const chart = $("svg", line);
	assert.ok(chart);
	assert.ok(
		[chart.tabIndex, chart.getAttribute("tabindex"), chart.getAttribute("tabIndex")].some((v) => String(v) === "0"),
		"reachable by keyboard",
	);

	const bars = $("#bars", root);
	assert.deepEqual($$(".legend span", bars).map(text), ["web", "ios"]);
	assert.equal(
		$$("svg > path, svg > rect", bars).filter((el) => el.getAttribute("fill")?.startsWith("var(--s")).length,
		4,
		"one mark per non-zero value, stacked",
	);
	assert.deepEqual(
		$$("svg > g > text", bars).slice(0, 5).map(text),
		["0", "2", "4", "6", "8"],
		"the axis fits the tallest stack (5) on round steps",
	);

	assert.equal($$("circle", $("#one", root)).length, 1, "a single day is a dot, not an invisible line");
	assert.equal(text($$("svg > g > text", $("#one", root))[4]), "€20.00");
	assert.deepEqual(
		$$("svg > g > text", $("#flat", root)).slice(0, 5).map(text),
		["0", "1", "2", "3", "4"],
		"all zeros still gets an axis",
	);
});

test("FunnelStream, CohortHeatmap, DataTable, Spark and Delta", async () => {
	const funnel = [
		{ stage: "level-1", reached: 100, completed: 90, completion: 90, win_rate: 80, fails: 20, drop: 10 },
		{
			stage: "a-very-long-stage-name",
			reached: 90,
			completed: 40,
			completion: 44.4,
			win_rate: 30,
			fails: 70,
			drop: 50,
		},
		{ stage: "level-3", reached: 45, completed: 30, completion: 66.7, win_rate: 60, fails: 10, drop: null },
	];
	const cohorts = {
		offsets: [0, 1],
		average: [100, 40],
		cohorts: [
			{ day: "2026-12-01", size: 20, values: [100, 40] },
			{ day: "2026-12-02", size: 10, values: [100, null] },
		],
	};
	const columns: { key: string; title: string; unit: Unit | "text" }[] = [
		{ key: "name", title: "Item", unit: "text" },
		{ key: "n", title: "Sold", unit: "count" },
		{ key: "rev", title: "Revenue", unit: "money" },
	];
	const rows = [
		{ name: "hat", n: 3, rev: 9 },
		{ name: "kite", n: 10, rev: 5 },
		{ name: "bell", n: 1, rev: null },
	];
	const root = await mount((c, h) =>
		h(
			"div",
			null,
			h("div", { id: "funnel" }, h(c.FunnelStream, { rows: funnel })),
			h("div", { id: "nofunnel" }, h(c.FunnelStream, { rows: [] })),
			h("div", { id: "cohort" }, h(c.CohortHeatmap, { data: cohorts })),
			h("div", { id: "nocohort" }, h(c.CohortHeatmap, { data: { offsets: [], average: [], cohorts: [] } })),
			h("div", { id: "table" }, h(c.DataTable, { columns, rows, currency: "USD" })),
			h("div", { id: "notable" }, h(c.DataTable, { columns, rows: [] })),
			h("div", { id: "spark" }, h(c.Spark, { values: [0, 5, 10], width: 104, height: 26 })),
			h("div", { id: "d1" }, h(c.Delta, { now: 120, before: 100 })),
			h("div", { id: "d2" }, h(c.Delta, { now: 40, before: 45, unit: "percent" })),
			h("div", { id: "d3" }, h(c.Delta, { now: 5, before: 10, good: "down" })),
			h("div", { id: "d4" }, h(c.Delta, { now: 100.2, before: 100 })),
			h("div", { id: "d5" }, h(c.Delta, { now: 5, before: 0 })),
			h("div", { id: "d6" }, h(c.Delta, { now: null, before: 3 })),
		),
	);

	const f = $("#funnel", root);
	assert.deepEqual($$("text.num", f).map(text), ["100", "90", "45"]);
	assert.deepEqual($$("text.stage", f).map(text), ["level-1", "a-very-long…", "level-3"], "long names are cut");
	assert.deepEqual($$("text.lost", f).map(text), ["−10%", "−50%"]);
	assert.match(text(f), /biggest drop/);
	$$("g.col", f)[1].dispatchEvent(new win.Event("focus"));
	await tick();
	assert.match(
		text($(".tip", f)),
		/a-very-long-stage-name.*Players reached90.*Completed it40 \(44\.4%\).*Lost before next stage50%/,
	);
	assert.match(text($("#nofunnel", root)), /No progress events in this period/);

	const c = $("#cohort", root);
	assert.deepEqual($$("thead th", c).map(text), ["First day", "New players", "Day 0", "Day 1"]);
	assert.deepEqual(
		$$("tbody tr", c).map((tr) => [...tr.children].map(text)),
		[
			["All", "30", "100%", "40%"],
			["Dec 1", "20", "100%", "40%"],
			["Dec 2", "10", "100%", ""],
		],
	);
	assert.match(text($("#nocohort", root)), /No new players in this period yet/);

	const t = $("#table", root);
	const firstColumn = () => $$("tbody tr td:first-child", t).map(text);
	assert.deepEqual(firstColumn(), ["hat", "kite", "bell"], "the order it was given");
	$$("th", t)[1].click();
	await tick();
	assert.deepEqual(firstColumn(), ["kite", "hat", "bell"], "first click: largest first");
	assert.equal($$("th", t)[1].getAttribute("aria-sort"), "descending");
	$$("th", t)[1].click();
	await tick();
	assert.deepEqual(firstColumn(), ["bell", "hat", "kite"]);
	$$("th", t)[0].click();
	await tick();
	assert.deepEqual(firstColumn(), ["kite", "hat", "bell"], "text sorts by letter");
	assert.equal(text($$("tbody tr", t).at(-1)?.children[2]), "–", "a missing value is a dash");
	assert.match(text($("#notable", root)), /Nothing here for this period/);

	assert.equal($("#spark polyline", root)?.getAttribute("points"), "2,23 52,13 102,3");
	assert.deepEqual(
		["d1", "d2", "d3", "d4", "d5", "d6"].map((id) => [
			text($(`#${id}`, root)),
			$(`#${id} .delta`, root)?.className.trim(),
		]),
		[
			["20% vs before", "delta good"],
			["5 pts vs before", "delta bad"],
			["50% vs before", "delta good"],
			["no change vs before", "delta"],
			["no earlier data", "delta"],
			["no earlier data", "delta"],
		],
	);
});

test("a widget for an unknown metric, a failed request and an empty period each say what happened", async () => {
	// The app's shared state as a widget sees it: the demo game, the last 7 days, and nothing else going on.
	const nothing = () => {};
	const app: App = {
		me: null,
		games: [],
		reloadGames: nothing,
		game: {
			id: "demo",
			name: "Paper Kites (demo)",
			public_key: null,
			previous_key: null,
			ingest_url: "",
			retention_days: null,
			meta: {
				platforms: [],
				fields: {},
				runtimes: [],
				countries: [],
				sources: [],
				events: [],
				stages: [],
				currencies: [],
				money: [],
				versions: [],
				first_day: null,
				installs: 0,
			},
		},
		reloadGame: nothing,
		filters: {
			days: 7,
			platform: "",
			runtime: "",
			version: "",
			country: "",
			source: "",
			compare: false,
			segment: "",
			segments: null,
		},
		setFilters: nothing,
		dashboards: [],
		reloadDashboards: nothing,
		segments: [],
		reloadSegments: nothing,
		segmentsLoaded: true,
		demoId: "demo",
		viewer: false,
		go: nothing,
		theme: "light",
		toggleTheme: nothing,
	};
	const root = await mount((c, h) =>
		h(
			c.AppCtx.Provider,
			{ value: app },
			h(c.Widget, { spec: { metric: "made_up" } }),
			h(c.Widget, { spec: { metric: "funnel", dim: "country" } }),
			h(c.Widget, { spec: { metric: "event_count", event: "never:sent" } }),
		),
	);
	assert.match(text(root), /Unknown metric “made_up”/);
	await until(() => /can't be broken down by country/.test(text(root)), "the server's refusal");
	await until(() => /Nothing recorded for this period for “never:sent”/.test(text(root)), "the empty state");
});

test("CSV export quotes what needs quoting and disarms spreadsheet formulas", async (t) => {
	await mount((_c, h) => h("div", null));
	const blobs = downloadedFiles(t);
	charts.csv(
		["Message", "Count"],
		[
			['=HYPERLINK("http://evil")', 3],
			["plain, with a comma", null],
			["+1", -2],
			['say "hi"', 0],
		],
		"errors",
	);
	assert.deepEqual(downloads, ["errors.csv"]);
	assert.deepEqual((await blobs[0].text()).split("\n"), [
		"Message,Count",
		`"'=HYPERLINK(""http://evil"")",3`,
		'"plain, with a comma",',
		"'+1,-2",
		'"say ""hi""",0',
	]);
});

test("a retention chart from any start event to any return event is added from the chart picker", async () => {
	await open("#/g/demo/d/retention");
	await loaded("Day 1 retention");
	await click("Duplicate to customise");
	await until(() => /Retention \(mine\)/.test(text($(".head h1"))), "the copy");
	const copy = location.hash.split("/").at(-1);
	await click("Edit");
	await click("Add a chart");
	const drawer = await until(() => $(".drawer"), "the chart picker");
	await type("Search metrics, e.g. retention, revenue, level", "from an event", drawer);
	await click("Retention from an event", drawer);
	const part = (label: string) => $$(".field", drawer).find((f) => text(f).startsWith(label));
	const start = await until(() => part("Start event"), "the start event picker");
	const back = await until(() => part("Return event"), "the return event picker");
	// It starts as ordinary retention: the first launch, back on any launch.
	assert.equal(field("Event type", start)?.value, "session_start");
	assert.equal(field("Event name", start), undefined, "a launch has no name");
	await until(() => {
		const q = queryOf(lastRequest("/metrics/event_retention?"));
		return q.get("start") === '{"type":"session_start"}' && q.get("back") === '{"type":"session_start"}';
	}, "the preview to ask for launches");
	// Counted from the tutorial, back on a purchase.
	await type("Event type", "design", start);
	await type("Event name", "tutorial:complete", start);
	await type("Event type", "business", back);
	await until(() => {
		const q = queryOf(lastRequest("/metrics/event_retention?"));
		return q.get("start") === '{"type":"design","name":"tutorial:complete"}' && q.get("back") === '{"type":"business"}';
	}, "the preview to follow both events");
	assert.match(text($("section.cell h3", drawer)), /Retention from an event: tutorial:complete to any business/);
	await server(`/api/games/demo/dashboards/${copy}`, { method: "DELETE" });
});

test("a chart can be split by an event field, and the picker offers it only when events carry fields", async () => {
	// A game whose events carry no fields yet has no "Field…" in its picker.
	const { id, key } = await server<Created>("/api/games", { method: "POST", body: { name: "Heroes" } });
	await open(`#/g/${id}/overview`);
	await click("New dashboard");
	const bare = await until(() => $(".drawer"), "the chart picker");
	await click("Event count", bare);
	assert.ok(field("Split by", bare), "event count can be split");
	assert.ok(!text(field("Split by", bare)).includes("Field…"), "no field keys, so no Field… option");
	await server(`/api/games/${id}/dashboards/${location.hash.split("/").at(-1)}`, { method: "DELETE" });

	await ingest(key, "install-heroes", [
		{ type: "design", name: "round:end", fields: { hero: "ada" } },
		{ type: "design", name: "round:end", fields: { hero: "ada" } },
		{ type: "design", name: "round:end", fields: { hero: "bo" } },
	]);
	await open(`#/g/${id}/overview`);
	await click("New dashboard");
	const drawer = await until(() => $(".drawer"), "the chart picker");
	await click("Event count", drawer);
	assert.ok(text(field("Split by", drawer)).includes("Field…"), "the game's events carry fields");
	assert.equal(field("Field to split by", drawer), undefined, "no key input until Field… is chosen");
	await type("Split by", "field", drawer);
	assert.deepEqual(
		$$("#mw-fields option", drawer).map((o) => o.getAttribute("value")),
		["hero"],
		"the keys are offered",
	);
	await type("Field to split by", "hero", drawer);
	await until(() => {
		const q = queryOf(lastRequest("/metrics/event_count?"));
		return q.get("dim") === "field" && q.get("field") === "hero";
	}, "the preview to split by hero");
	await until(() => /by field hero/.test(text($("section.cell h3", drawer))), "the title");
	await type("Split by", "", drawer);
	await until(() => queryOf(lastRequest("/metrics/event_count?")).get("field") === null, "no field without the split");
	await server(`/api/games/${id}/dashboards/${location.hash.split("/").at(-1)}`, { method: "DELETE" });
});

// --- Explore

// A chart drawn with two lines, each named in the legend: what comparing two segments draws.
const twoLines = (title: string) =>
	until(() => {
		const w = widget(title);
		return w && $$(".legend span", w).length === 2 && $(".wbody svg", w) ? w : null;
	}, `two lines on "${title}"`);
// A chart drawn, with no error on it.
const drawn = (title: string) =>
	until(() => {
		const w = widget(title);
		return w && !$(".err", w) && $(".wbody svg", w) ? w : null;
	}, `"${title}" drawn`);

test("explore a metric, compare two segments, add it to a dashboard, reload the link and see the same chart", async (t) => {
	await platformSegment("ex_windows", "On Windows", "is");
	await platformSegment("ex_elsewhere", "Elsewhere", "is_not");
	const made: string[] = [];
	t.after(async () => {
		for (const id of ["ex_windows", "ex_elsewhere"])
			await server(`/api/games/demo/segments/${id}`, { method: "DELETE" });
		for (const id of made) await server(`/api/games/demo/dashboards/${id}`, { method: "DELETE" });
	});
	await open("#/g/demo/overview");
	await loaded("Daily players");
	await click("Explore", $(".side"));
	await until(() => text($(".head h1")) === "Explore", "the Explore page");
	assert.equal(text($(".side [aria-current=page]")), "Explore");
	await drawn("Daily players");
	await type("Search metrics", "day 1");
	const listed = $$(".seglist button").map(text);
	assert.ok(listed.includes("Day 1 retention") && listed.length < 10, listed.join());
	await click("Day 1 retention", $(".seglist"));
	await drawn("Day 1 retention");
	assert.equal(queryOf(location.hash).get("m"), "d1", "the address follows");
	await check("Compare segments", true);
	await check("On Windows", true);
	await check("Elsewhere", true);
	const chart = await twoLines("Day 1 retention");
	assert.deepEqual($$(".legend span", chart).map(text).sort(), ["Elsewhere", "On Windows"]);
	await until(
		() => queryOf(location.hash).get("seg") === "ex_windows,ex_elsewhere",
		"the address keeps the comparison",
	);
	await click("7 days");
	await until(() => queryOf(location.hash).get("days") === "7", "and the period");

	await click("Copy link");
	await until(() => copied, "the link copied");
	assert.equal(copied, location.href);

	// Add to a new dashboard: its widget compares the same two segments.
	await click("Add to dashboard…");
	await click("A new dashboard");
	await until(() => control("Open it"), "the new dashboard's link");
	const boards = async () => (await server<Boards>("/api/games/demo/dashboards")).dashboards;
	const board = (await boards()).find((d) => d.name === "Day 1 retention");
	assert.ok(board, "a dashboard named after the chart");
	made.push(board.id);
	assert.deepEqual(board.layout, [{ metric: "d1", w: 6, segments: ["ex_windows", "ex_elsewhere"] }]);
	// Adding again, to that dashboard, puts a second chart on it.
	await click("Add to dashboard…");
	await click("Day 1 retention", await until(() => $(".actions .menu"), "the list of dashboards"));
	for (let i = 0; i < 100 && (await boards()).find((d) => d.id === board.id)?.layout.length !== 2; i++) await tick();
	assert.equal((await boards()).find((d) => d.id === board.id)?.layout.length, 2);

	// The link, opened afresh, shows the same chart: the same metric, period and comparison.
	const link = copied;
	await open(link.slice(link.indexOf("#")));
	await until(() => text($(".head h1")) === "Explore", "Explore again");
	await twoLines("Day 1 retention");
	assert.equal(field("Compare segments")?.checked, true);
	assert.equal(text($(".filters [aria-pressed=true]")), "7 days");
	await until(() => {
		const q = queryOf(lastRequest("/metrics/d1?"));
		return q.get("segment") === "ex_elsewhere" && q.get("from") === addDays(q.get("to") ?? "", -6);
	}, "each segment asked for, over the week");

	// And so does the dashboard, whatever its own filter bar says.
	location.hash = `#/g/demo/d/${board.id}`;
	await until(() => text($(".head h1")) === "Day 1 retention", "the dashboard");
	const onBoard = await until(() => {
		const w = $$("section.cell").filter((s) => text($("h3", s)) === "Day 1 retention");
		return w.length === 2 && w.every((c) => $$(".legend span", c).length === 2) ? w : null;
	}, "both charts comparing the two segments");
	assert.deepEqual($$(".legend span", onBoard[0]).map(text).sort(), ["Elsewhere", "On Windows"]);
});

test("Explore's address falls back to defaults for what it can't use, and asks for a funnel or events where a metric needs them", async (t) => {
	await server("/api/games/demo/funnels/ex_shop", {
		method: "PUT",
		body: {
			name: "Shop",
			def: { steps: [{ type: "design", name: "shop:open" }, { type: "business" }], window_hours: 24 },
		},
	});
	t.after(() => server("/api/games/demo/funnels/ex_shop", { method: "DELETE" }));
	const junk = [
		"m=nope",
		"dim=%22",
		"seg=a%20b,ghost",
		"segment=ghost",
		`start=${encodeURIComponent("{nope")}`,
		"days=-3",
		"platform=switch",
		"viz=stream",
	].join("&");
	await open(`#/g/demo/explore?${junk}`);
	await drawn("Daily players");
	await until(() => queryOf(location.hash).get("seg") === "", "a segment the game doesn't have dropped");
	const q = queryOf(location.hash);
	assert.equal(q.get("m"), "dau", "the address says what is shown");
	assert.equal(q.get("segment"), null);
	assert.equal(q.get("days"), "30");
	assert.equal(q.get("platform"), null);
	assert.equal(q.get("viz"), null, "a way of drawing the metric doesn't have");

	// The custom funnel asks for a saved funnel, and the request carries it.
	await type("Search metrics", "custom funnel");
	await click("Custom funnel", $(".seglist"));
	await type("Funnel", "ex_shop");
	await until(() => queryOf(lastRequest("/metrics/custom_funnel?")).get("funnel") === "ex_shop", "asked with it");
	await until(() => $$(".fbars li").length === 2, "its two steps as bars");
	assert.equal(queryOf(location.hash).get("funnel"), "ex_shop");

	// Retention from an event asks for the events it counts from and back to.
	await type("Search metrics", "from an event");
	await click("Retention from an event", $(".seglist"));
	const start = await until(() => $('[aria-label="Start event"]'), "the start event");
	await type("Event type", "design", start);
	await type("Event name", "tutorial:complete", start);
	await until(
		() =>
			queryOf(lastRequest("/metrics/event_retention?")).get("start") === '{"type":"design","name":"tutorial:complete"}',
		"asked from the tutorial",
	);
	assert.equal(queryOf(location.hash).get("back"), '{"type":"session_start"}');

	// An address edited by hand is read again.
	location.hash = "#/g/demo/explore?m=revenue&dim=country";
	await loaded("Revenue by country");
	assert.equal(field("Split by")?.value, "country");
});

test("an event named like an object's own key (constructor, __proto__) never breaks Explore or the chart picker", async () => {
	// The game has no such events, so the chart says so (loaded() waits for a drawn chart).
	const nothing = (title: string) =>
		until(() => /Nothing recorded/.test(text($(".wbody", widget(title)))), `"${title}" answered`);
	await open("#/g/demo/explore?m=event_count&event=constructor");
	await nothing("Event count: constructor");
	assert.equal(field("Event name or prefix")?.value, "constructor");
	assert.equal(
		requests.filter((r) => r.startsWith("GET /api/games/demo/segments")).length,
		1,
		"Explore uses the segments the app already has",
	);
	for (const odd of ["__proto__", "toString"]) {
		location.hash = `#/g/demo/explore?m=event_count&event=${odd}`;
		await nothing(`Event count: ${odd}`);
	}
	location.hash = "#/g/demo/overview";
	await loaded("Daily players");
	await click("New dashboard");
	const drawer = await until(() => $(".drawer"), "the chart picker");
	await click("Event count", drawer);
	await type("Which event?", "__proto__", drawer);
	await until(() => text($("section.cell h3", drawer)) === "Event count: __proto__", "the preview for __proto__");
	assert.ok(field("Split by", drawer), "the picker is still there");
	await server(`/api/games/demo/dashboards/${location.hash.split("/").at(-1)}`, { method: "DELETE" });
});

test("a dashboard chart whose funnel or compared segments were deleted says so, and the picker names a funnel", async (t) => {
	await platformSegment("ex_kept", "Kept", "is");
	await server("/api/games/demo/funnels/ex_named", {
		method: "PUT",
		body: {
			name: "Shop visits",
			def: { steps: [{ type: "design", name: "shop:open" }, { type: "business" }], window_hours: 24 },
		},
	});
	await server("/api/games/demo/dashboards/gone", {
		method: "PUT",
		body: {
			name: "Gone",
			layout: [
				{ metric: "custom_funnel", funnel: "never_was", w: 12 },
				{ metric: "d1", segments: ["ex_kept", "gone_a", "gone_b"], title: "Some left" },
				{ metric: "d7", segments: ["gone_c"], title: "None left" },
			],
		},
	});
	t.after(async () => {
		await server("/api/games/demo/dashboards/gone", { method: "DELETE" });
		await server("/api/games/demo/funnels/ex_named", { method: "DELETE" });
		await server("/api/games/demo/segments/ex_kept", { method: "DELETE" });
	});
	await open("#/g/demo/d/gone");
	const funnel = await until(() => widget("Custom funnel: never_was"), "the funnel chart");
	await until(() => /Funnel deleted/.test(text(funnel)), "the note");
	assert.doesNotMatch(text(funnel), /GET |\/api\//, "no HTTP route on screen");
	assert.equal(lastRequest("/metrics/custom_funnel?"), "", "nothing asked for a funnel that is gone");
	const some = await loaded("Some left");
	await until(() => /Segments deleted: gone_a, gone_b\. This chart leaves them out\./.test(text(some)), "plural note");
	const none = await loaded("None left");
	await until(() => /Segment deleted: gone_c\. This chart shows all players\./.test(text(none)), "all gone note");

	// The chart picker titles a funnel chart by the funnel's name.
	await click("Edit");
	await click("Add a chart");
	const drawer = await until(() => $(".drawer"), "the chart picker");
	await type("Search metrics, e.g. retention, revenue, level", "custom funnel", drawer);
	await click("Custom funnel", drawer);
	await type("Funnel", "ex_named", drawer);
	await until(() => text($("section.cell h3", drawer)) === "Custom funnel: Shop visits", "the funnel's name");
});

test("on the public demo Explore offers only the charts it has canned answers for", async () => {
	const usual = env;
	const untouchable = {
		prepare() {
			throw new Error("the demo reached the database");
		},
	};
	env = { ...env, DEMO_HOST: "x", DB: untouchable as unknown as D1Database };
	try {
		await open("#/", { signedIn: false, shows: ".shell" });
		await until(() => location.hash === "#/g/demo/overview", "the demo game's overview");
		await loaded("Daily players");
		await click("Explore", $(".side"));
		await drawn("Daily players");
		const offered = $$(".seglist button").map(text);
		assert.ok(offered.includes("Custom funnel") && offered.includes("Revenue"), offered.join());
		assert.ok(!offered.includes("Event field spread"), "the demo game sends no fields");
		assert.equal(control("Add to dashboard…"), undefined, "nothing is saved");
		assert.ok(control("Copy link"));
		assert.equal($('[aria-label="Chart grain"]'), null, "no hourly answers");
		await type("Search metrics", "event count");
		await click("Event count", $(".seglist"));
		await drawn("Event count by name");
		assert.equal(field("Split by"), undefined, "the one split it has answers for");
		await type("Search metrics", "retention");
		await click("Day 1 retention", $(".seglist"));
		await drawn("Day 1 retention");
		await check("Compare segments", true);
		await check("Payers", true);
		await check("Beat level 6", true);
		await twoLines("Day 1 retention");
		await click("Retention from an event", $(".seglist"));
		await type("Retention events", "1");
		await until(() => {
			const w = $("section.cell");
			return w && /tutorial:complete/.test(text($("h3", w))) && $(".wbody svg", w);
		}, "retention from the tutorial");
		// A link with events the demo has no answers for shows the first pair it has.
		const shop = encodeURIComponent('{"type":"design","name":"shop:open"}');
		location.hash = `#/g/demo/explore?m=event_retention&start=${shop}&back=${encodeURIComponent('{"type":"session_start"}')}`;
		await until(() => {
			const w = $("section.cell");
			return w && /app launch to app launch/.test(text($("h3", w))) && $(".wbody svg", w);
		}, "retention from a launch");
		assert.equal(field("Retention events")?.value, "0");
		await type("Search metrics", "funnel");
		await click("Custom funnel", $(".seglist"));
		await until(() => $$(".fbars li").length >= 2, "the canned funnel");
		await type("Split by", "platform");
		await until(() => $$(".fgroup h3").length > 1, "bars per platform");
		assert.ok(!/no data for this view/.test(text($(".main"))), "every chart asked for has an answer");
		assert.deepEqual([...new Set(requests)], ["GET /api/me"], "the Worker is asked nothing else");
	} finally {
		env = usual;
	}
});

// --- the agent chat

// A fake Workers AI binding for the Worker: each run() answers with the next scripted reply (the last one repeats).
// Replies come in the shape newer models answer with, as test/unit/agent.test.ts does.
type Ran = { messages: { role: string; content?: string | null }[] };
function workersAi(t: TestContext, replies: object[]) {
	const calls: Ran[] = [];
	const run = async (_model: string, inputs: Ran): Promise<object> => {
		calls.push(structuredClone(inputs));
		return replies[Math.min(calls.length - 1, replies.length - 1)];
	};
	Object.assign(env, { AI: { run } });
	t.after(() => Reflect.deleteProperty(env, "AI"));
	return calls;
}
const modelAsks = (name: string, args: Record<string, unknown>) => ({
	choices: [
		{
			message: {
				content: null,
				tool_calls: [{ id: "call_0", type: "function", function: { name, arguments: JSON.stringify(args) } }],
			},
		},
	],
	usage: { prompt_tokens: 100, completion_tokens: 10 },
});
const modelSays = (content: string) => ({
	choices: [{ message: { content } }],
	usage: { prompt_tokens: 120, completion_tokens: 30 },
});
const configNow = () => server<{ version: number; values: Record<string, unknown> }>("/api/games/demo/config");
const publishNow = async (values: Record<string, unknown>) =>
	server("/api/games/demo/config", {
		method: "PUT",
		body: { values, expected_version: (await configNow()).version },
	});
const drawer = () => $("[role=dialog][aria-label='Ask the agent']:not([hidden])");
async function ask(question: string) {
	await type("Your question", question, drawer());
	await click("Send", drawer());
}

test("ask a question, see the answer and the steps", async (t) => {
	const calls = workersAi(t, [
		modelAsks("get_game_report", { days: 7 }),
		modelSays("Players quit most at **level 3**.\n\n- retention: `D1`\n- see [the dashboard](#/g/demo/engagement)"),
	]);
	await open("#/g/demo/overview");
	await loaded("Daily players");
	await click("Ask the agent", $(".side"));
	await until(drawer, "the drawer");
	assert.deepEqual(
		$$(".chips button", drawer()).map(text),
		["Where do players quit?", "What changed this week?", "Is the A/B test done?", "Why did revenue change?"],
		"suggestions before the first question",
	);
	await click("Where do players quit?", drawer());
	await until(() => /level 3/.test(text($(".turn.assistant", drawer()))), "the answer");
	const answer = $(".turn.assistant", drawer());
	assert.equal(text($("strong", answer)), "level 3");
	assert.equal(text($("li code", answer)), "D1");
	assert.equal($("a", answer)?.getAttribute("href"), "#/g/demo/engagement");
	assert.equal($$("li", answer).length, 2);
	const [step] = $$("details.step", drawer());
	assert.match(text($("summary", step)), /7 days/, "the step shows its summary");
	assert.ok(!step.hasAttribute("open"), "steps start collapsed");
	assert.equal($(".chips", drawer()), null, "the suggestions go once there is a conversation");
	assert.equal(calls[0].messages.at(-1)?.content, "Where do players quit?");
	assert.equal(lastRequest("POST /api/games/demo/agent"), "POST /api/games/demo/agent");
	assert.match(win.sessionStorage.getItem("mw_agent:demo") ?? "", /Where do players quit\?/);
	// The history is kept for the game; New chat clears it.
	await click("New chat", drawer());
	await until(() => $(".chips", drawer()) && !$(".turn", drawer()), "an empty chat");
	await until(() => win.sessionStorage.getItem("mw_agent:demo") === null, "the history to be forgotten");
});

// What a tab keeps while the admin token, which the tests sign in with, is asking the agent.
const CONVERSATION = {
	mw_member: "admin_token:",
	"mw_agent:demo": JSON.stringify([{ role: "user", text: "What was the revenue?" }]),
};
const conversation = async () => {
	await click("Ask the agent", $(".side"));
	return text(await until(drawer, "the drawer"));
};

test("an agent conversation stays over a reload for the member who had it", async (t) => {
	workersAi(t, []);
	await open("#/g/demo/overview", { kept: CONVERSATION });
	await loaded("Daily players");
	assert.match(await conversation(), /What was the revenue/);
});

test("an agent conversation is gone when another member is signed in after a reload", async (t) => {
	workersAi(t, []);
	const { cookie } = await member("viewer", ["demo"]);
	await open("#/g/demo/overview", { as: cookie, kept: CONVERSATION });
	await loaded("Daily players");
	assert.doesNotMatch(await conversation(), /What was the revenue/);
});

test("an agent conversation is gone when the session ends without signing out here", async (t) => {
	workersAi(t, []);
	const next = await member("viewer", ["demo"], "Next member");
	await open("#/g/demo/overview", { kept: CONVERSATION });
	await loaded("Daily players");
	jar = "";
	await click("7 days");
	await until(() => $(".login"), "the sign-in form");
	assert.equal(win.sessionStorage.length, 0, "nothing is left behind the sign-in form");
	await type("Email", next.email);
	await type("Password", password);
	await click("Sign in");
	await until(() => /Next member/.test(text($(".account"))), "the next member's account");
	assert.doesNotMatch(await conversation(), /What was the revenue/);
});

test("a long conversation sends only its last turns", async (t) => {
	const calls = workersAi(t, [modelSays("Still here.")]);
	await open("#/g/demo/overview");
	await loaded("Daily players");
	// More turns than a request may carry, kept from before.
	const earlier = Array.from({ length: 300 }, (_, i) =>
		i % 2 ? { role: "assistant", text: `answer ${i}`, steps: [], cards: [] } : { role: "user", text: `question ${i}` },
	);
	win.sessionStorage.setItem("mw_agent:demo", JSON.stringify(earlier));
	await click("Ask the agent", $(".side"));
	await until(drawer, "the drawer");
	await ask("And now?");
	await until(() => /Still here/.test(text($$(".turn.assistant", drawer()).at(-1))), "the answer");
	assert.equal($(".turn.error", drawer()), null);
	const sent = calls[0].messages.slice(1).map((m) => m.content);
	assert.equal(sent.at(-1), "And now?");
	assert.ok(sent.length <= 8, `${sent.length} turns`);
});

test("the drawer opens with Ctrl+J and from Ask about this, with the question to edit", async (t) => {
	workersAi(t, [modelSays("Fine.")]);
	await open("#/g/demo/overview");
	const w = await loaded("Daily players");
	assert.equal(drawer(), null);
	win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true }));
	await until(drawer, "the drawer from the keyboard");
	win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "j", ctrlKey: true, bubbles: true }));
	await until(() => !drawer(), "the drawer closed again");
	await click("Ask about this", w);
	await until(drawer, "the drawer from the chart");
	await until(() => field("Your question", drawer())?.value, "the question");
	const asked = field("Your question", drawer())?.value ?? "";
	assert.match(asked, /Daily players/);
	assert.match(asked, /\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}/, "the period");
	assert.equal(lastRequest("POST /api/games/demo/agent"), "", "nothing is sent until the person sends it");
	win.dispatchEvent(new win.KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
	const palette = await until(() => $(".palette"), "the palette");
	await type("Go to a dashboard, a game, a metric…", "Ask the agent", palette);
	assert.ok($$("[role=option]", palette).some((o) => text(o).startsWith("Ask the agent")));
	await until(() => $$(".findings li").length > 0, "findings");
	assert.ok(control("Ask about this", $(".findings")), "each finding has it too");
});

test("apply a proposal publishes a new config version", async (t) => {
	await publishNow({ coins: 100, speed: 2 });
	const before = await configNow();
	workersAi(t, [
		modelAsks("propose_config_change", { set: { coins: 150, bonus: true }, remove: ["speed"], summary: "More coins." }),
		modelSays("I propose raising coins to 150."),
	]);
	await open("#/g/demo/overview");
	await click("Ask the agent", $(".side"));
	await ask("Give players more coins");
	const card = await until(() => $(".proposal", drawer()), "the proposal card");
	assert.match(text(card), /More coins\./);
	await until(() => $(".diff li", card), "the diff");
	const rows = $$(".diff li", card).map(text);
	assert.ok(
		rows.some((r) => r.startsWith("Changed coins: 100 → 150")),
		rows.join("|"),
	);
	assert.ok(
		rows.some((r) => r.startsWith("Added bonus: true")),
		rows.join("|"),
	);
	assert.ok(
		rows.some((r) => r.startsWith("Removed speed: 2")),
		rows.join("|"),
	);
	assert.ok(control("Dismiss", card));
	assert.equal((await configNow()).version, before.version, "nothing is published until Apply");
	await click("Apply", card);
	await until(() => /Published as version/.test(text($(".proposal", drawer()))), "the published note");
	const after = await configNow();
	assert.equal(after.version, before.version + 1);
	assert.deepEqual(after.values, { coins: 150, bonus: true });
	assert.equal(requests.filter((r) => r.startsWith("PUT /api/games/demo/config")).length, 1);
	assert.equal(control("Apply", $(".proposal", drawer())), undefined, "applied once");
});

test("a proposal made on an old config says so when applied, and Dismiss removes it", async (t) => {
	await publishNow({ coins: 100 });
	workersAi(t, [
		modelAsks("propose_config_change", { set: { coins: 120 }, summary: "A bit more." }),
		modelSays("Proposed."),
	]);
	await open("#/g/demo/overview");
	await click("Ask the agent", $(".side"));
	await ask("More coins?");
	const card = await until(() => $(".proposal", drawer()), "the proposal card");
	const before = await configNow();
	await publishNow({ coins: 100, other: 1 });
	await click("Apply", card);
	await until(() => /changed since/.test(text($(".proposal .err", drawer()))), "the conflict message");
	assert.match(text($(".proposal .err", drawer())), /version/);
	assert.equal((await configNow()).version, before.version + 1, "the proposal was not published");
	await click("Dismiss", $(".proposal", drawer()));
	await until(() => /Dismissed/.test(text($(".turn.assistant", drawer()))), "dismissed");
	assert.equal(control("Apply", drawer()), undefined);
});

test("a proposal made on a config that has changed since says so, and can't be applied", async (t) => {
	await publishNow({ coins: 100 });
	let round = 0;
	const run = async () => {
		round++;
		if (round === 1) return modelAsks("propose_config_change", { set: { coins: 120 }, summary: "A bit more." });
		// Someone publishes while the agent is still answering.
		await publishNow({ coins: 100, other: 1 });
		return modelSays("Proposed.");
	};
	Object.assign(env, { AI: { run } });
	t.after(() => Reflect.deleteProperty(env, "AI"));
	await open("#/g/demo/overview");
	await click("Ask the agent", $(".side"));
	await ask("More coins?");
	const card = await until(() => $(".proposal", drawer()), "the proposal card");
	await until(() => /changed since/.test(text(card)), "the note that the config moved on");
	assert.match(text(card), /version/);
	assert.equal(control("Apply", card)?.hasAttribute("disabled"), true);
	assert.ok(control("Dismiss", card), "it can still be dismissed");
});

test("a viewer sees a proposal without Apply", async (t) => {
	await publishNow({ coins: 100 });
	workersAi(t, [modelAsks("propose_config_change", { set: { coins: 999 }, summary: "Lots." }), modelSays("Proposed.")]);
	const viewer = await member("viewer", ["demo"], "Reader");
	await open("#/g/demo/overview", { as: viewer.cookie });
	await click("Ask the agent", $(".side"));
	await ask("Set coins to 999");
	const card = await until(() => $(".proposal", drawer()), "the proposal card");
	assert.equal(control("Apply", card), undefined);
	assert.match(text(card), /Your role can't change config/);
	await until(() => $(".diff li", card), "the diff");
	assert.ok($$(".diff li", card).length > 0, "the change is still shown");
});

test("an agent that fails shows the reason it was given", async (t) => {
	const run = async () => {
		throw new Error("3036: out of neurons");
	};
	Object.assign(env, { AI: { run } });
	t.after(() => Reflect.deleteProperty(env, "AI"));
	await open("#/g/demo/overview");
	await click("Ask the agent", $(".side"));
	await ask("Hello?");
	const err = await until(() => $(".turn.error", drawer()), "the error");
	assert.ok(text(err).length > 20);
	assert.equal($(".turn.assistant", drawer()), null);
});

test("without Workers AI the button explains how to enable it", async () => {
	await open("#/g/demo/overview");
	await loaded("Daily players");
	await click("Ask the agent", $(".side"));
	const panel = await until(() => $("[role=dialog][aria-label='Ask the agent']"), "the panel");
	assert.match(text(panel), /Workers AI/);
	assert.match(text(panel), /"ai" binding/);
	assert.match(text(panel), /wrangler\.jsonc/);
	assert.match(text(panel), /celld/);
	assert.match(text(panel), /AI_BASE_URL/, "and how to use another provider");
	assert.equal(field("Your question", panel), undefined, "no chat");
	assert.equal(control("Ask about this"), undefined, "no links on the charts either");
	control("Close", panel)?.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	await until(() => !drawer(), "it to close on Escape, as with an agent to ask");
});
