// Runs the built SDK (public/sdk/maywind.js) in a pretend browser and lets it talk to the real Worker.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, afterEach, before, beforeEach, type TestContext, test } from "node:test";
import type { Options } from "../../sdk/maywind.ts";
import { isPlatform, SDK_ID } from "../../sdk/wire.ts";
import { type Created, handle, localBindings, type Platform } from "../worker.ts";

type Sdk = typeof import("../../sdk/maywind.ts");
const ENDPOINT = "https://mw.test";
const realFetch = globalThis.fetch,
	realSetInterval = globalThis.setInterval,
	realWarn = console.warn;
let proxy: Platform,
	env: Env,
	n = 0;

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
});
after(() => proxy?.dispose());

// --- the pretend browser: storage, page events, the network and the clock's interval
// Each fake has only the members the SDK uses. They are put on globalThis with Object.assign, which takes them
// as they are; the tests keep their own typed handles (page, net) to drive them.

type Page = {
	storage: Map<string, string>;
	on: Record<string, (e?: { key: string; newValue: string | null }) => void>;
	intervals: (() => void)[];
	document: { visibilityState: "visible" | "hidden"; addEventListener(type: string, f: () => void): void };
};
// One request the SDK made to /v1/e: how it was sent, what it carried, and what the Worker answered.
type Post = {
	path: string;
	query: string;
	via: "fetch" | "beacon";
	keepalive: boolean;
	body: {
		events: { type: string; value?: number; n?: number }[];
		ab?: Record<string, string>;
		platform?: string;
		runtime?: string;
		sdk?: string;
		source?: string;
	};
	status: number;
};
type Net = {
	mode: "online" | "offline" | "lost" | number; // "lost": the Worker stores the batch, but the reply never arrives
	posts: Post[];
	configs: string[]; // the query of each GET /v1/c
	pending: Set<Promise<unknown>>;
	hold: Promise<void> | null;
	tooBig: number; // keepalive requests the browser refused for their size
};
type Outgoing = { method?: string; body?: string | Blob; keepalive?: boolean };
// A browser refuses a keepalive request (sendBeacon, or fetch with keepalive) whose body is over 64 KiB.
const KEEPALIVE_LIMIT = 65_536;
const bytes = (text: string) => new TextEncoder().encode(text).length;

let net: Net, page: Page, warnings: string[];
function browser(storage: Record<string, string> = {}) {
	const kept = new Map(Object.entries(storage));
	const on: Page["on"] = {};
	const listen = (type: string, f: () => void) => {
		on[type] = f;
	};
	page = { storage: kept, on, intervals: [], document: { visibilityState: "visible", addEventListener: listen } };
	Object.assign(globalThis, {
		localStorage: {
			getItem: (k: string) => kept.get(k) ?? null,
			setItem: (k: string, v: unknown) => kept.set(k, String(v)),
			removeItem: (k: string) => kept.delete(k),
		},
		document: page.document,
		addEventListener: listen,
		// A real interval would keep the test process alive.
		setInterval: (f: () => void) => {
			page.intervals.push(f);
			return 0;
		},
	});
}
// The saved queue of the page's last game: kept per key, as mw_q:<key>.
const savedQueue = () => [...page.storage].find(([k]) => k.startsWith("mw_q:"))?.[1];
const hide = () => {
	page.document.visibilityState = "hidden";
	page.on.visibilitychange();
};
const show = () => {
	page.document.visibilityState = "visible";
	page.on.visibilitychange();
};

beforeEach(() => {
	net = { mode: "online", posts: [], configs: [], pending: new Set(), hold: null, tooBig: 0 };
	warnings = [];
	console.warn = (...a: unknown[]) => warnings.push(a.join(" "));
	const deliver = async (target: string, init: Outgoing, via: Post["via"]) => {
		if (net.mode === "offline") throw new TypeError("Failed to fetch");
		const [path, query = ""] = target.split("?");
		const body = typeof init.body === "string" ? init.body : await init.body?.text();
		const keepalive = via === "beacon" || init.keepalive === true;
		if (keepalive && bytes(body ?? "") > KEEPALIVE_LIMIT) {
			net.tooBig++;
			throw new TypeError("Failed to fetch: keepalive body over 64 KiB");
		}
		const post: Post = { path, query, via, keepalive, body: body ? JSON.parse(body) : { events: [] }, status: 0 };
		if (path === "/v1/e") net.posts.push(post);
		if (path === "/v1/c") net.configs.push(query);
		if (net.hold) await net.hold;
		if (net.mode === "lost") {
			await handle(new Request(`http://x${target}`, { method: init.method, body }), env);
			throw new TypeError("Failed to fetch");
		}
		const res =
			typeof net.mode === "number"
				? new Response(null, { status: net.mode })
				: await handle(new Request(`http://x${target}`, { method: init.method, body }), env);
		post.status = res.status;
		return res;
	};
	const tracked = <T>(p: Promise<T>) => {
		net.pending.add(p);
		p.then(
			() => net.pending.delete(p),
			() => net.pending.delete(p),
		);
		return p;
	};
	Object.assign(globalThis, {
		fetch: (url: string | URL, init: Outgoing = {}) =>
			String(url).startsWith(ENDPOINT)
				? tracked(deliver(String(url).slice(ENDPOINT.length), init, "fetch"))
				: realFetch(url, init),
	});
	Object.defineProperty(globalThis, "navigator", {
		configurable: true,
		writable: true,
		value: {
			sendBeacon: (url: string, blob: Blob) => {
				if (blob.size > KEEPALIVE_LIMIT) {
					net.tooBig++;
					return false;
				}
				tracked(deliver(String(url).slice(ENDPOINT.length), { method: "POST", body: blob }, "beacon")).catch(() => {});
				return true;
			},
		},
	});
	browser();
});
afterEach(() => {
	Object.assign(globalThis, { fetch: realFetch, setInterval: realSetInterval });
	console.warn = realWarn;
	Reflect.deleteProperty(globalThis, "Capacitor");
	Reflect.deleteProperty(globalThis, "__TAURI_INTERNALS__");
});

// Lets everything the SDK started (config download, sends) finish.
async function drain() {
	for (let i = 0; i < 4; i++) {
		await new Promise((r) => setImmediate(r));
		while (net.pending.size) await Promise.allSettled(net.pending);
	}
}
// A fresh copy of the built SDK, as after a page load; its types are the source's. Storage survives unless a
// new browser() is made.
const load = (): Promise<Sdk> => import(`../../public/sdk/maywind.js?${++n}`);
const adminApi = async <T>(path: string, method = "GET", body?: unknown) => {
	const res = await handle(
		new Request(`http://x/api${path}`, {
			method,
			body: body === undefined ? undefined : JSON.stringify(body),
			headers: { authorization: "Bearer s3cret" },
		}),
		env,
	);
	return res.json<T>();
};
const newGame = () => adminApi<Created>("/games", "POST", { name: `SDK ${++n}` });
type Stored = {
	type: string;
	name: string | null;
	status: string | null;
	value: number | null;
	item: string | null;
	currency: string | null;
	session_id: string;
	install_id: string;
	version: string;
	platform: string;
	runtime: string;
};
const stored = async (id: string) =>
	(
		await env.DB.prepare(
			"SELECT type, name, status, value, item, currency, session_id, install_id, version, platform, runtime FROM events WHERE project_id = ? ORDER BY ts, rowid",
		)
			.bind(id)
			.all<Stored>()
	).results;
async function start(game: Created, over: Partial<Options> = {}) {
	const sdk = await load();
	sdk.init({ key: game.key, version: "1.2.3", endpoint: `${ENDPOINT}/`, ...over });
	await drain();
	return sdk;
}

// --- sending

test("every kind of event the SDK sends is stored by the Worker", async () => {
	const game = await newGame();
	const sdk = await start(game);
	sdk.progress("level-1", "complete", 120);
	sdk.design("shop:open");
	sdk.purchase("coin_pack", 1.99, "usd", "shop");
	sdk.earn("coins", 50, "level_reward");
	sdk.spend("coins", 20, "powerup");
	sdk.ad("level_end", "reward", { network: "admob", revenue: 0.01 });
	sdk.error("Boss fight crashed", "critical");
	await sdk.flush();
	const rows = await stored(game.id);
	assert.deepEqual(
		rows.map((r) => [r.type, r.name, r.status, r.value, r.item, r.currency]),
		[
			["session_start", null, null, null, null, null],
			["progress", "level-1", "complete", 120, null, null],
			["design", "shop:open", null, null, null, null],
			["business", "coin_pack", null, 1.99, "shop", "USD"],
			["resource", "coins", "source", 50, "level_reward", null],
			["resource", "coins", "sink", 20, "powerup", null],
			["ad", "level_end", "reward", 0.01, "admob", null],
			["error", "Boss fight crashed", "critical", null, null, null],
		],
	);
	assert.equal(new Set(rows.map((r) => r.session_id)).size, 1);
	assert.ok(
		rows.every(
			(r) =>
				r.version === "1.2.3" &&
				r.platform === "other" && // the pretend browser names no OS
				r.runtime === "browser" &&
				r.install_id === page.storage.get("mw_id"),
		),
	);
	assert.match(page.storage.get("mw_id") ?? "", /^[0-9a-f]{32}$/);
	assert.ok(net.posts.every((p) => p.status === 204));
	assert.equal(savedQueue(), "[]", "nothing is left queued");
});

test("the built SDK sends ts/<SDK_VERSION> on every batch, and the README states that version", async () => {
	const game = await newGame();
	const sdk = await start(game);
	sdk.design("shop:open");
	await sdk.flush();
	assert.ok(net.posts.length > 0);
	for (const p of net.posts) {
		assert.equal(p.body.sdk, `ts/${sdk.SDK_VERSION}`);
		assert.match(p.body.sdk ?? "", SDK_ID);
	}
	assert.match(readFileSync("sdk/README.md", "utf8"), new RegExp(`SDK version: \\*\\*${sdk.SDK_VERSION}\\*\\*`));
});

test("init needs a key and a version, runs once, and detects Capacitor", async () => {
	const game = await newGame();
	const sdk = await load();
	assert.throws(() => sdk.init({ key: "", version: "1", endpoint: ENDPOINT }), /key and version/);
	// A key that cannot go in a URL is as unusable as a missing one, and is refused up front so a send never throws.
	assert.throws(() => sdk.init({ key: "pk_\uD800", version: "1", endpoint: ENDPOINT }), /key and version/);
	sdk.design("too-early"); // before init: ignored
	Object.assign(globalThis, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios" } });
	sdk.init({ key: game.key, version: "1.0.0", endpoint: ENDPOINT });
	sdk.init({ key: "pk_other", version: "9.9.9", endpoint: ENDPOINT }); // ignored
	await drain();
	const rows = await stored(game.id);
	assert.deepEqual(
		rows.map((r) => [r.type, r.platform, r.runtime, r.version]),
		[["session_start", "ios", "app", "1.0.0"]],
	);
	assert.equal(page.intervals.length, 1, "one flush timer");
});

test("without an endpoint init says so once, sends nothing and never throws, as when a build variable is unset", async () => {
	for (const endpoint of [undefined, ""]) {
		browser();
		warnings.length = 0;
		const sdk = await load();
		// What `endpoint: import.meta.env.VITE_MAYWIND_URL` passes when the variable is unset; its type says a string.
		sdk.init({ key: "pk_a", version: "1.0.0", endpoint: endpoint as string });
		await sdk.ready; // a game waiting for its config goes on with the fallbacks
		sdk.design("shop:open");
		await sdk.flush();
		await drain();
		assert.deepEqual(Object.keys(page.on), [], "it listens to nothing on the page");
		assert.deepEqual([net.posts, net.configs, page.intervals], [[], [], []], `endpoint ${JSON.stringify(endpoint)}`);
		assert.equal(sdk.config("speed", 1.5), 1.5);
		assert.equal(warnings.length, 1);
		assert.match(warnings[0], /endpoint/);
	}
});

test("a browser run by a program sends nothing and downloads nothing, unless the game asks for it", async () => {
	const chrome = (name: string) => `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ${name}`;
	const automated: Record<string, unknown>[] = [
		{ webdriver: true },
		{ userAgent: chrome("HeadlessChrome/131.0.0.0 Safari/537.36") },
		{ userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" },
		{ userAgent: "Mozilla/5.0 (compatible; YandexBot/3.0)" },
		{ userAgent: "Mozilla/5.0 (compatible; Baiduspider/2.0)" },
		{ userAgent: "CCBot/2.0 (https://commoncrawl.org/faq/)" },
	];
	const game = await newGame();
	const open = async (nav: Record<string, unknown>, over: Partial<Options> = {}) => {
		browser();
		net.posts = [];
		net.configs = [];
		warnings.length = 0;
		Object.assign(navigator, { userAgent: undefined, webdriver: undefined }, nav);
		const sdk = await start(game, over);
		sdk.design("shop:open");
		await sdk.ready; // a game waiting for its config goes on with the fallbacks
		await sdk.flush();
		await drain();
		return sdk;
	};
	for (const nav of automated) {
		const sdk = await open(nav);
		assert.deepEqual([net.posts, net.configs, page.intervals], [[], [], []], JSON.stringify(nav));
		assert.equal(sdk.config("speed", 1.5), 1.5);
		assert.equal(warnings.length, 1);
		assert.match(warnings[0], /automated: true/, "a developer testing by script is told how to send");
		// A game that applies the player's saved consent at each start must not switch it on.
		sdk.optOut(false);
		await drain();
		assert.deepEqual(net.posts, []);
	}
	const sent = () => net.posts.flatMap((p) => p.body.events.map((e) => e.type));
	await open({ webdriver: true }, { automated: true });
	assert.deepEqual(sent(), ["session_start", "design"], "a game's own browser tests can send");
	assert.deepEqual(warnings, []);
	// Players: webdriver is false in every browser a person uses, and Cubot makes phones.
	for (const nav of [
		{ webdriver: false, userAgent: chrome("Chrome/131.0.0.0 Safari/537.36") },
		{ userAgent: "Mozilla/5.0 (Linux; Android 13; CUBOT P80) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36" },
	]) {
		await open(nav);
		assert.deepEqual(sent(), ["session_start", "design"], JSON.stringify(nav));
	}
});

test("the SDK detects the OS, and whether it runs in a browser or an installed app", async () => {
	const WIN =
		"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
	const MAC =
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
	const IPHONE =
		"Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
	const ANDROID =
		"Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
	const LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
	const CROS =
		"Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
	const capacitor = (native: boolean, platform: string) => ({
		Capacitor: { isNativePlatform: () => native, getPlatform: () => platform },
	});
	// What the browser says, what else is on the page, and what the SDK should send.
	const cases: [Record<string, unknown>, Record<string, unknown>, string, string][] = [
		[{ userAgent: WIN }, {}, "windows", "browser"],
		[{ userAgent: MAC, maxTouchPoints: 0 }, {}, "macos", "browser"],
		[{ userAgent: MAC, maxTouchPoints: 5 }, {}, "ios", "browser"], // iPadOS Safari says it is a Mac
		[{ userAgent: IPHONE, maxTouchPoints: 5 }, {}, "ios", "browser"],
		[{ userAgent: ANDROID }, {}, "android", "browser"], // says Linux too
		[{ userAgent: LINUX }, {}, "linux", "browser"],
		[{ userAgent: CROS }, {}, "other", "browser"],
		[{ userAgent: "" }, {}, "other", "browser"],
		[{ userAgent: WIN, userAgentData: { platform: "macOS" } }, {}, "macos", "browser"], // the client hint wins
		[{ userAgent: CROS, userAgentData: { platform: "Chrome OS" } }, {}, "other", "browser"],
		[{ userAgent: ANDROID, userAgentData: { platform: "" } }, {}, "android", "browser"], // an empty hint is no hint
		[{ userAgent: `${MAC} Electron/33.2.0` }, {}, "macos", "app"],
		[{ userAgent: `${WIN} Electron/33.2.0`, userAgentData: { platform: "Windows" } }, {}, "windows", "app"],
		[{ userAgent: LINUX }, { __TAURI_INTERNALS__: {} }, "linux", "app"],
		[{ userAgent: IPHONE }, capacitor(true, "ios"), "ios", "app"],
		[{ userAgent: ANDROID }, capacitor(true, "android"), "android", "app"],
		[{ userAgent: WIN }, capacitor(false, "web"), "windows", "browser"], // a Capacitor app opened as a web page
	];
	const game = await newGame();
	for (const [nav, globals, platform, runtime] of cases) {
		browser();
		net.posts = [];
		Object.assign(navigator, { userAgent: undefined, userAgentData: undefined, maxTouchPoints: undefined }, nav);
		Object.assign(globalThis, globals);
		const sdk = await load();
		sdk.init({ key: game.key, version: "1.0.0", endpoint: ENDPOINT });
		await drain();
		const sent = net.posts[0]?.body;
		assert.deepEqual([sent?.platform, sent?.runtime], [platform, runtime], JSON.stringify({ nav, globals }));
		for (const k of Object.keys(globals)) Reflect.deleteProperty(globalThis, k);
	}
});

test("an event the server would refuse is dropped by the SDK, so it cannot take a batch down with it", async () => {
	const game = await newGame();
	const sdk = await start(game);
	sdk.earn("coins", 0, "level_reward"); // a reward of nothing
	sdk.spend("coins", -5);
	sdk.purchase("pack", 1, "dollars");
	sdk.purchase("pack", -1, "USD");
	sdk.error("");
	sdk.error(" \n\t");
	// A game written in plain JavaScript can pass anything, so these three are wrong on purpose.
	// @ts-expect-error not a progress status
	sdk.progress("level-1", "won");
	// @ts-expect-error not an ad action
	sdk.ad("level_end", "skip");
	sdk.design("bad name!");
	sdk.design("x", Infinity);
	// @ts-expect-error a value must be a number
	sdk.design("x", "5");
	sdk.earn("coins", 5, "bad item!");
	sdk.design("kept");
	await sdk.flush();
	assert.deepEqual(
		net.posts.map((p) => p.status),
		net.posts.map(() => 204),
		"no batch was refused",
	);
	assert.deepEqual(
		(await stored(game.id)).map((r) => r.name ?? r.type),
		["session_start", "kept"],
	);
	assert.equal(warnings.length, 12, "each dropped event is explained to the developer");
});

test("a failed send keeps the events, across a restart, until the server takes them", async () => {
	const game = await newGame();
	net.mode = "offline";
	const first = await start(game);
	first.design("while-offline");
	await first.flush();
	assert.equal(JSON.parse(savedQueue() ?? "[]").length, 2, "queued on disk");
	net.mode = 503;
	await first.flush();
	net.mode = 429;
	await first.flush();
	assert.equal(JSON.parse(savedQueue() ?? "[]").length, 2, "a busy server is retried, not given up on");

	net.mode = "online";
	await start(game); // the next launch
	const rows = await stored(game.id);
	assert.deepEqual(
		rows.map((r) => r.name ?? r.type),
		["session_start", "while-offline", "session_start"],
	);
	assert.equal(new Set(rows.map((r) => r.session_id)).size, 2, "each launch is its own session and its own batch");
	assert.equal(new Set(rows.map((r) => r.install_id)).size, 1);
});

test("the timer waits longer after each failed send, up to 5 minutes, and sends at every tick again once one works", async () => {
	const game = await newGame();
	net.mode = 503;
	const sdk = await start(game); // the first send fails
	// The timer's ticks at which the SDK tried to send, of the next `n`.
	const tried = async (n: number) => {
		const at: number[] = [];
		for (let tick = 1; tick <= n; tick++) {
			const before = net.posts.length;
			page.intervals[0]();
			await drain();
			if (net.posts.length > before) at.push(tick);
		}
		return at;
	};
	assert.deepEqual(await tried(120), [2, 6, 14, 30, 60, 90, 120], "20, 40, 80, 160, then 300 seconds apart");
	// Asked to send now, it does; and a send that works ends the waiting.
	net.mode = "online";
	await sdk.flush();
	assert.equal(savedQueue(), "[]");
	for (const name of ["one", "two"]) {
		sdk.design(name);
		assert.deepEqual(await tried(1), [1]);
	}
});

test("a player's first visit says where they came from, and every later batch repeats it", async (t) => {
	const game = await newGame();
	t.after(() => Reflect.deleteProperty(globalThis, "location"));
	const visit = (href: string, referrer = "") => {
		const { hostname, search } = new URL(href);
		Object.assign(globalThis, { location: { hostname, search } });
		Object.assign(page.document, { referrer });
	};
	const sent = () => net.posts.at(-1)?.body.source;
	const firstVisit = async (href: string, referrer?: string) => {
		browser();
		visit(href, referrer);
		await start(game);
		return sent();
	};
	assert.equal(await firstVisit("https://game.test/", "https://www.reddit.com/r/WebGames/"), "reddit.com");
	assert.equal(await firstVisit("https://game.test/?utm_source=Winter%20News", "https://mail.test/"), "winter_news");
	assert.equal(await firstVisit("https://game.test/play", "https://game.test/"), "direct", "its own site's page");
	assert.equal(await firstVisit("https://game.test/", "not an address"), "direct");
	assert.equal(await firstVisit("https://game.test/"), "direct");

	// The next launch comes from somewhere else: the first visit's answer stays.
	assert.equal(await firstVisit("https://game.test/", "https://itch.io/"), "itch.io");
	visit("https://game.test/?utm_source=later", "https://else.test/");
	await start(game);
	assert.equal(sent(), "itch.io");
	const row = await env.DB.prepare("SELECT source FROM install_log WHERE project_id = ? AND install_id = ?")
		.bind(game.id, page.storage.get("mw_id"))
		.first<{ source: string | null }>();
	assert.equal(row?.source, "itch.io");

	// Another game on the same site is a first visit of its own, and a player from before this was measured is not one.
	const other = await newGame();
	await start(other);
	assert.equal(sent(), "later");
	browser({ mw_id: "install-from-before", [`mw_q:${game.key}`]: "[]" });
	visit("https://game.test/", "https://itch.io/");
	await start(game);
	assert.equal(sent(), undefined);

	// An installed app (Capacitor here) has no site it came from.
	browser();
	visit("https://localhost/");
	Object.assign(globalThis, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios" } });
	await start(game);
	assert.equal(net.posts.at(-1)?.body.runtime, "app");
	assert.equal(sent(), undefined);
});

test("two games on one site never send each other's saved events or use each other's cached config", async () => {
	// Pages of different games can share an origin (a portal serving many games): saved state belongs to one key.
	const a = await newGame();
	const b = await newGame();
	await adminApi(`/games/${a.id}/config`, "PUT", { values: { speed: 9 }, expected_version: 0 });
	const first = await start(a);
	assert.equal(first.config("speed", 1), 9);
	net.mode = "offline";
	first.design("game-a-only");
	await first.flush();

	const second = await start(b); // the other game, in the same browser, still offline
	assert.equal(second.config("speed", 1), 1, "not game A's cached values");
	net.mode = "online";
	second.design("game-b");
	await second.flush();
	assert.deepEqual(
		(await stored(b.id)).map((r) => r.name ?? r.type),
		["session_start", "game-b"],
	);

	await (await start(a)).flush(); // game A's next launch sends what it kept
	assert.ok((await stored(a.id)).some((r) => r.name === "game-a-only"));

	// A queue saved under the bare name, by an older SDK, can't say whose it is: it is left unread.
	browser({ mw_q: JSON.stringify([{ type: "design", name: "whose", ts: Date.now(), s: "old", n: 0, v: "1.0.0" }]) });
	await (await start(b)).flush();
	assert.ok(!(await stored(b.id)).some((r) => r.name === "whose"));
});

test("a build with a new key takes over what the game saved under its old ones", async () => {
	const game = await newGame();
	await adminApi(`/games/${game.id}/config`, "PUT", { values: { speed: 9 }, expected_version: 0 });
	const before = await start(game);
	const install = before.installId();
	net.mode = "offline";
	before.design("saved-under-the-old-key");
	await before.flush();

	const { public_key: key } = await adminApi<{ public_key: string }>(`/games/${game.id}/key`, "POST");
	const after = await start({ ...game, key }, { previousKeys: ["pk_never_played", game.key] });
	assert.equal(after.config("speed", 1), 9, "the cached config, while offline");
	assert.equal(after.installId(), install);
	assert.deepEqual(
		[...page.storage.keys()].filter((k) => k.endsWith(`:${game.key}`)),
		[],
		"moved, not copied",
	);
	net.mode = "online";
	net.posts = [];
	await after.flush();
	assert.ok(net.posts.length > 0 && net.posts.every((p) => p.query === `k=${key}`), "sent with the new key");
	assert.equal((await stored(game.id)).filter((r) => r.name === "saved-under-the-old-key").length, 1);

	// What the new key already has wins: an old tab's leftovers don't replace it.
	const leftover = JSON.stringify([
		{ type: "design", name: "leftover", ts: Date.now(), s: "session-old-1", n: 0, v: "1" },
	]);
	browser({ [`mw_q:${key}`]: "[]", [`mw_q:${game.key}`]: leftover });
	await (await start({ ...game, key }, { previousKeys: [game.key] })).flush();
	assert.ok(!(await stored(game.id)).some((r) => r.name === "leftover"));
});

test("a batch the server refuses for good is dropped, and the developer is told why once", async () => {
	const game = await newGame();
	const sdk = await start(game, { version: "1.0 (beta)" });
	sdk.design("a");
	await sdk.flush();
	sdk.design("b");
	await sdk.flush();
	assert.ok(net.posts.length >= 2 && net.posts.every((p) => p.status === 400));
	assert.equal(savedQueue(), "[]");
	assert.equal(warnings.filter((w) => /bad version/.test(w)).length, 1);
	assert.equal((await stored(game.id)).length, 0);
});

test("a long queue goes out in batches of 100 and never grows past 500", async () => {
	const game = await newGame();
	net.mode = "offline";
	const sdk = await start(game);
	for (let i = 0; i < 600; i++) sdk.design("tick", i);
	assert.equal(JSON.parse(savedQueue() ?? "[]").length, 500);
	net.mode = "online";
	await sdk.flush();
	assert.deepEqual(
		net.posts.map((p) => p.body.events.length),
		[100, 100, 100, 100, 100],
	);
	const rows = await stored(game.id);
	assert.equal(rows.length, 500);
	assert.deepEqual([rows[0].value, rows.at(-1)?.value], [100, 599], "the oldest are the ones dropped");
});

test("a heavy queue goes out in batches under the browser's 64 KiB keepalive limit, none refused", async () => {
	const game = await newGame();
	net.mode = "offline";
	const sdk = await start(game);
	for (let i = 0; i < 100; i++) sdk.error(`boom ${i}`, "error", undefined, `${"d".repeat(3999)}${i % 10}`);
	net.mode = "online";
	await sdk.flush();
	assert.equal(net.tooBig, 0, "no request refused for its size");
	assert.ok(net.posts.length > 2, `${net.posts.length} batches`);
	for (const p of net.posts) {
		assert.equal(p.status, 204);
		assert.ok(bytes(JSON.stringify(p.body)) <= 60_000);
		assert.equal(p.keepalive, true, "a batch within the budget keeps keepalive");
	}
	assert.equal((await stored(game.id)).filter((r) => r.type === "error").length, 100);
	assert.equal(savedQueue(), "[]");
});

test("a heavy queue hidden at once goes out in beacons under 64 KiB and stays queued until a flush confirms it", async () => {
	const game = await newGame();
	const sdk = await start(game);
	net.mode = "offline";
	for (let i = 0; i < 100; i++) sdk.error(`boom ${i}`, "error", undefined, `${"d".repeat(3999)}${i % 10}`);
	net.mode = "online";
	hide();
	await drain();
	assert.equal(net.tooBig, 0);
	assert.ok(net.posts.filter((p) => p.via === "beacon").length > 2);
	// The errors and session_end: session_start went when the game started.
	assert.equal(JSON.parse(savedQueue() ?? "[]").length, 101, "kept until a normal flush has a 2xx");
	await sdk.flush();
	assert.equal(savedQueue(), "[]");
	const errors = (await stored(game.id)).filter((r) => r.type === "error");
	assert.equal(errors.length, 100, "sent twice, stored once");
});

test("a page that is closing keeps its events when the beacon is refused and the keepalive request fails", async () => {
	const game = await newGame();
	const sdk = await start(game);
	navigator.sendBeacon = () => false;
	net.mode = "offline";
	sdk.design("last-words");
	page.on.pagehide();
	await drain();
	const saved = JSON.parse(savedQueue() ?? "[]") as { name?: string }[];
	assert.ok(
		saved.some((e) => e.name === "last-words"),
		"still queued on disk",
	);
	net.mode = "online";
	await start(game); // the next launch sends it
	assert.ok((await stored(game.id)).some((r) => r.name === "last-words"));
});

test("the saved queue keeps the newest events within 1,000,000 bytes", async () => {
	const game = await newGame();
	net.mode = "offline";
	const sdk = await start(game);
	for (let i = 0; i < 300; i++) sdk.error(`boom ${i}`, "error", undefined, `${"d".repeat(3995)}${i}`.slice(-4000));
	const text = savedQueue() ?? "[]";
	const saved = JSON.parse(text) as { name?: string }[];
	assert.ok(bytes(text) <= 1_000_000, `${bytes(text)} bytes`);
	assert.ok(saved.length < 300 && saved.length > 200, `${saved.length} kept`);
	assert.equal(saved.at(-1)?.name, "boom 299", "the newest stay");
	assert.ok(!saved.some((e) => e.name === "boom 0"), "the oldest go");
});

// --- consent

test("opting out drops the queue, sends nothing and is remembered; opting back in resumes", async () => {
	const game = await newGame();
	net.mode = "offline";
	const sdk = await start(game);
	sdk.design("before");
	sdk.optOut();
	net.mode = "online";
	assert.equal(sdk.isOptedOut(), true);
	assert.equal(savedQueue(), undefined);
	sdk.design("ignored");
	await sdk.flush();
	hide();
	await drain();

	const again = await start(game); // still off after a restart
	again.design("ignored-too");
	await again.flush();
	assert.equal(net.posts.length, 0);
	assert.equal((await stored(game.id)).length, 0);

	again.optOut(false);
	again.optOut(false); // already on: nothing more happens
	again.design("after");
	await again.flush();
	assert.equal(again.isOptedOut(), false);
	assert.deepEqual(
		(await stored(game.id)).map((r) => r.name ?? r.type),
		["session_start", "after"],
	);
});

test("a player who opted out causes no request at the next start: ready resolves and the cached config applies; opting back in downloads it", async () => {
	const game = await newGame();
	const cached = JSON.stringify({ v: 1, values: { speed: 2 }, experiments: [] });
	browser({ mw_off: "1", [`mw_cfg:${game.key}`]: cached });
	const sdk = await start(game);
	await sdk.ready;
	sdk.design("ignored");
	await sdk.flush();
	hide();
	await drain();
	assert.deepEqual([net.configs, net.posts], [[], []]);
	assert.equal(sdk.config("speed", 1), 2, "the config from before");

	sdk.optOut(false);
	await drain();
	assert.equal(net.configs.length, 1, "the download the start skipped");
	assert.equal(sdk.config("speed", 1), 1, "the fresh config: this game has none");
	assert.deepEqual(
		(await stored(game.id)).map((r) => r.type),
		["session_start"],
	);
	sdk.optOut();
	sdk.optOut(false);
	await drain();
	assert.equal(net.configs.length, 1, "downloaded once a launch");
});

test("where storage is blocked, opting out still holds for the page, before init and after it", async () => {
	const no = () => {
		throw new Error("denied");
	};
	Object.assign(globalThis, { localStorage: { getItem: no, setItem: no, removeItem: no } });
	const game = await newGame();
	const before = await load();
	before.optOut();
	before.init({ key: game.key, version: "1.0.0", endpoint: ENDPOINT });
	await before.ready;
	const after = await start(game);
	const made = () => [net.configs.length, net.posts.length];
	assert.deepEqual(made(), [1, 1], "only the one that had not opted out yet");
	after.optOut();
	for (const sdk of [before, after]) {
		assert.equal(sdk.isOptedOut(), true);
		sdk.design("ignored");
		await sdk.flush();
	}
	hide();
	await drain();
	assert.deepEqual(made(), [1, 1]);

	before.optOut(false);
	await drain();
	assert.equal(before.isOptedOut(), false);
	assert.deepEqual(made(), [2, 2], "back on");
});

test("opting out is remembered when the saved queue has filled the storage", async () => {
	const game = await newGame();
	net.mode = "offline";
	const sdk = await start(game);
	sdk.design("before");
	const kept = page.storage;
	const used = () => [...kept].reduce((sum, [k, v]) => sum + k.length + v.length, 0);
	const quota = used();
	Object.assign(localStorage, {
		setItem: (k: string, v: unknown) => {
			const had = kept.get(k);
			if (used() - (had === undefined ? 0 : k.length + had.length) + k.length + String(v).length > quota)
				throw new Error("QuotaExceededError");
			kept.set(k, String(v));
		},
	});
	sdk.optOut();
	assert.equal(kept.get("mw_off"), "1");
	assert.equal(savedQueue(), undefined);
});

test("opting out before init drops what an earlier launch saved: opting back in does not send it", async () => {
	const game = await newGame();
	net.mode = "offline";
	(await start(game)).design("before");
	assert.match(savedQueue() ?? "", /before/);
	net.mode = "online";
	const sdk = await load();
	sdk.optOut();
	sdk.init({ key: game.key, version: "1.2.3", endpoint: ENDPOINT });
	await drain();
	assert.equal(savedQueue(), undefined);
	sdk.optOut(false);
	await drain();
	await sdk.flush();
	assert.deepEqual(
		(await stored(game.id)).map((r) => r.name ?? r.type),
		["session_start"],
	);
});

// Two tabs of one game share the storage. `tell` is the browser telling a tab what the other one did to the opt-out.
async function twoTabs(game: Created) {
	const one = await start(game),
		toOne = page.on.storage;
	const two = await start(game),
		toTwo = page.on.storage;
	const tell = (to: Page["on"][string], newValue: "1" | null, key = "mw_off") => to({ key, newValue });
	return { one, two, tellOne: tell.bind(null, toOne), tellTwo: tell.bind(null, toTwo) };
}
const named = async (game: Created) => (await stored(game.id)).flatMap((r) => r.name ?? []);

test("opting out in one tab stops another that is halfway through sending, and drops what it still held", async () => {
	const game = await newGame();
	const { one, two, tellOne } = await twoTabs(game);
	for (let i = 0; i < 250; i++) one.design("before");
	net.posts = [];
	let answer = () => {};
	net.hold = new Promise((r) => {
		answer = r;
	});
	const flushed = one.flush();
	two.optOut();
	answer(); // the server is faster than the news from the other tab
	net.hold = null;
	await flushed;
	assert.equal(net.posts.length, 1, "only the batch that was already on its way");
	assert.equal(savedQueue(), undefined, "and the queue is not saved again");

	tellOne("1");
	two.optOut(false);
	tellOne(null);
	await one.flush();
	await drain();
	assert.equal((await named(game)).length, 100);
});

test("opting out in one tab drops what an idle one still held, also when the player opts back in at once", async () => {
	const game = await newGame();
	const { one, two, tellOne } = await twoTabs(game);
	one.design("before");
	tellOne("1", "another-key");
	assert.match(savedQueue() ?? "", /before/, "other keys are not the SDK's business");
	two.optOut();
	two.optOut(false);
	tellOne("1");
	tellOne(null);
	one.design("after");
	await one.flush();
	assert.deepEqual(await named(game), ["after"]);
});

test("opting back in from another tab counts for the tab that opted out, which has not deleted what the other saved", async () => {
	const game = await newGame();
	const { one, two, tellOne, tellTwo } = await twoTabs(game);
	one.optOut();
	tellTwo("1");
	two.optOut(false);
	net.mode = "offline";
	two.design("kept");
	for (const tick of page.intervals) tick();
	await drain();
	assert.match(savedQueue() ?? "", /kept/);

	tellOne(null);
	assert.equal(one.isOptedOut(), false);
	net.mode = "online";
	one.design("again");
	await one.flush();
	await two.flush();
	assert.deepEqual((await named(game)).sort(), ["again", "kept"]);
});

// --- event numbers

const queuedNs = () => (JSON.parse(savedQueue() ?? "[]") as { n: number }[]).map((e) => e.n);

test("sdk: n starts at 0 in a session and grows by 1 per event", async () => {
	const game = await newGame();
	net.mode = "offline";
	const sdk = await start(game);
	sdk.design("a");
	sdk.design("b");
	assert.deepEqual(queuedNs(), [0, 1, 2]);
	assert.equal(page.storage.has("mw_n"), false, "no counter is kept between launches");
});

test("sdk: n restarts at 0 in the next session, and queued events keep theirs across a restart", async () => {
	const game = await newGame();
	net.mode = "offline";
	const sdk = await start(game);
	sdk.design("a");
	assert.deepEqual(queuedNs(), [0, 1]);
	const again = await start(game); // a reload: a new session, the queue is kept
	again.design("c");
	assert.deepEqual(queuedNs(), [0, 1, 0, 1]);
	const sessions = (JSON.parse(savedQueue() ?? "[]") as { s: string }[]).map((e) => e.s);
	assert.equal(sessions[0], sessions[1]);
	assert.equal(sessions[2], sessions[3]);
	assert.notEqual(sessions[0], sessions[2]);
});

test("sdk: a batch the Worker stored but whose reply was lost is retried with the same n and stored once", async () => {
	const game = await newGame();
	const sdk = await start(game);
	net.mode = "lost";
	sdk.design("once");
	await sdk.flush();
	assert.equal((await stored(game.id)).length, 2, "the Worker stored the batch");
	net.mode = "online";
	await sdk.flush();
	const posts = net.posts.filter((p) => p.body.events.some((e) => e.type === "design"));
	assert.equal(posts.length, 2);
	const nums = (post: Post) => post.body.events.map((e) => e.n);
	assert.deepEqual(nums(posts[1]), nums(posts[0]));
	assert.ok(nums(posts[0]).every((x) => typeof x === "number"));
	assert.deepEqual(
		(await stored(game.id)).map((r) => r.name ?? r.type),
		["session_start", "once"],
	);
});

// --- robustness

test("damaged saved state does not stop the game from starting", async () => {
	const game = await newGame();
	for (const storage of [
		{ [`mw_q:${game.key}`]: "null" },
		{ [`mw_q:${game.key}`]: '{"a":1}' },
		{ [`mw_q:${game.key}`]: "{broken" },
		{ [`mw_q:${game.key}`]: "[null]" },
		{ [`mw_q:${game.key}`]: '[1,"x",[],{}]' },
		{ [`mw_cfg:${game.key}`]: "{broken" },
		{ [`mw_cfg:${game.key}`]: '{"v":1,"values":{},"experiments":[{"id":"e","variants":[]}]}' },
	] as Record<string, string>[]) {
		browser(storage);
		const sdk = await load();
		assert.doesNotThrow(
			() => sdk.init({ key: game.key, version: "1.0.0", endpoint: ENDPOINT }),
			JSON.stringify(storage),
		);
		sdk.design("ok");
		await drain();
		await sdk.flush();
	}
	assert.equal((await stored(game.id)).filter((r) => r.name === "ok").length, 7);
});

test("a damaged event in the saved queue does not take the ones beside it down", async () => {
	const game = await newGame();
	const saved = (n: number, more: object) => ({ ts: Date.now(), s: "a".repeat(32), v: "1.0.0", n, ...more });
	const events = [
		saved(0, { type: "design", name: "good" }),
		null,
		saved(1, { type: "design", name: "not a name" }),
		saved(2, { type: "design", name: "no-time", ts: undefined }),
		saved(3, { type: "design", name: "half-time", ts: 1.5 }),
	];
	browser({ [`mw_q:${game.key}`]: JSON.stringify(events) });
	const sdk = await start(game);
	await sdk.flush();
	assert.deepEqual((await stored(game.id)).map((r) => r.name ?? r.type).sort(), ["good", "session_start"]);
	assert.deepEqual(warnings, [], "nothing was refused");
});

test("storage that refuses to work (private mode) still lets events through", async () => {
	const game = await newGame();
	const no = () => {
		throw new Error("denied");
	};
	Object.assign(globalThis, { localStorage: { getItem: no, setItem: no, removeItem: no } });
	const sdk = await load();
	sdk.init({ key: game.key, version: "1.0.0", endpoint: ENDPOINT });
	sdk.design("ok");
	await drain();
	await sdk.flush();
	assert.deepEqual(
		(await stored(game.id)).map((r) => r.name ?? r.type),
		["session_start", "ok"],
	);
});

// --- sessions and the page going away

test("going to the background ends the session with its length; coming back after five minutes starts a new one", async (t) => {
	const game = await newGame();
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const sdk = await start(game);
	t.mock.timers.tick(30000);
	sdk.design("played");
	hide();
	await drain();
	const beacon = net.posts.find((p) => p.via === "beacon");
	assert.deepEqual(
		beacon?.body.events.map((e) => [e.type, e.value]),
		[
			["design", undefined],
			["session_end", 30000],
		],
	);

	t.mock.timers.tick(60000); // a short look elsewhere: same session
	show();
	sdk.design("back-soon");
	hide();
	await drain();
	t.mock.timers.tick(6 * 60000); // a long break: a new session
	show();
	sdk.design("back-later");
	await sdk.flush();
	const rows = await stored(game.id);
	assert.deepEqual(
		rows.map((r) => r.name ?? r.type),
		["session_start", "played", "session_end", "back-soon", "session_end", "session_start", "back-later"],
	);
	const sessions = [...new Set(rows.map((r) => r.session_id))];
	assert.equal(sessions.length, 2);
	assert.equal(rows.find((r) => r.name === "back-soon")?.session_id, sessions[0]);
	assert.equal(rows.at(-1)?.session_id, sessions[1]);
	assert.deepEqual(
		net.posts.at(-1)?.body.events.map((e) => e.n),
		[0, 1],
		"a session that starts after a break counts from 0",
	);
});

test("coming back after five minutes downloads the config again, so a game left open doesn't keep old values", async (t) => {
	const game = await newGame();
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const sdk = await start(game);
	let told = 0;
	sdk.onConfig(() => told++);
	assert.equal(net.configs.length, 1);
	hide();
	t.mock.timers.tick(60000);
	show();
	await drain();
	assert.equal(net.configs.length, 1, "not after a short look elsewhere");
	hide();
	t.mock.timers.tick(6 * 60000);
	show();
	await drain();
	assert.equal(net.configs.length, 2);
	assert.equal(told, 1, "the game hears of it");
	// A player who opted out causes no request, this one included.
	sdk.optOut();
	hide();
	t.mock.timers.tick(6 * 60000);
	show();
	await drain();
	assert.equal(net.configs.length, 2);
});

// The monotonic clock, set by hand: playable() measures with performance.now(), not the wall clock.
function clock(t: TestContext) {
	let now = 1000;
	t.mock.method(performance, "now", () => now);
	return (to: number) => {
		now = to;
	};
}
const boots = async (id: string) => (await stored(id)).filter((r) => r.type === "perf" && r.name === "boot");

test("playable() sends boot once per session", async (t) => {
	const game = await newGame();
	const setNow = clock(t);
	const sdk = await start(game);
	setNow(1000 + 2345.6789);
	sdk.playable();
	setNow(1000 + 9000);
	sdk.playable(); // a second call in the same session does nothing
	await sdk.flush();
	const rows = await boots(game.id);
	assert.deepEqual(
		rows.map((r) => r.value),
		[2345.679],
		"milliseconds since init",
	);
	assert.ok(
		net.posts.every((p) => p.status === 204),
		"the Worker accepts it",
	);
});

test("a new session can send boot again, measured from when that session started", async (t) => {
	const game = await newGame();
	t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
	const setNow = clock(t);
	const sdk = await start(game);
	setNow(1500);
	sdk.playable();
	hide();
	await drain();
	t.mock.timers.tick(6 * 60000);
	setNow(500_000);
	show(); // a new session starts here
	setNow(500_250);
	sdk.playable();
	await sdk.flush();
	assert.deepEqual(
		(await boots(game.id)).map((r) => r.value),
		[500, 250],
	);
});

test("events already on their way are not sent a second time when the page is hidden", async () => {
	const game = await newGame();
	const sdk = await start(game);
	let release = () => {};
	net.hold = new Promise<void>((r) => {
		release = r;
	});
	sdk.design("in-flight");
	const sending = sdk.flush(); // waits on the held request
	await new Promise((r) => setImmediate(r));
	sdk.design("later");
	hide();
	show();
	sdk.design("after-return"); // queued while the first request is still out: it must not be mistaken for part of it
	net.hold = null;
	release();
	await sending;
	await drain();
	await sdk.flush();
	const names = (await stored(game.id)).map((r) => r.name ?? r.type);
	assert.deepEqual(
		names.filter((x) => x === "in-flight"),
		["in-flight"],
		"stored once",
	);
	assert.ok(names.includes("later") && names.includes("session_end"));
	assert.deepEqual(
		names.filter((x) => x === "after-return"),
		["after-return"],
		"what was queued meanwhile is kept and sent",
	);
});

test("an event saved before event numbers existed is left to the normal flush, so it is stored once", async () => {
	const game = await newGame();
	net.mode = 503; // the first send fails: the saved event stays queued
	browser({
		[`mw_q:${game.key}`]: JSON.stringify([
			{ type: "design", name: "unnumbered", ts: Date.now(), s: "old-session", v: "1.0.0" },
		]),
	});
	const sdk = await start(game);
	net.mode = "online";
	sdk.design("numbered");
	hide();
	await drain();
	const beaconed = net.posts
		.filter((p) => p.via === "beacon")
		.flatMap((p) => p.body.events.map((e) => ("name" in e ? e.name : undefined)));
	assert.ok(beaconed.includes("numbered"), "a numbered event goes in the beacon");
	assert.ok(!beaconed.includes("unnumbered"), "an unnumbered one does not: the Worker can't tell a resend from it");
	await sdk.flush();
	assert.equal(savedQueue(), "[]");
	assert.deepEqual(
		(await stored(game.id)).filter((r) => r.name === "unnumbered").length,
		1,
		"stored once, by the flush",
	);
});

test("a page that is closing sends through a keepalive request when the beacon is refused", async () => {
	const game = await newGame();
	const sdk = await start(game);
	navigator.sendBeacon = () => false;
	sdk.design("last-words");
	page.on.pagehide();
	await drain();
	assert.equal(net.posts.at(-1)?.via, "fetch");
	assert.ok((await stored(game.id)).some((r) => r.name === "last-words"));
});

// --- remote config and A/B variants

test("remote config values arrive, an install stays in its variant, and the variant is reported once", async () => {
	const game = await newGame();
	await adminApi(`/games/${game.id}/config`, "PUT", { values: { speed: 2, greeting: "hi" } });
	await adminApi(`/games/${game.id}/experiments`, "PUT", {
		id: "pace",
		status: "running",
		variants: [
			{ name: "control", weight: 1, values: {} },
			{ name: "fast", weight: 1, values: { speed: 3 } },
		],
	});

	const sdk = await load();
	let calls = 0;
	const stop = sdk.onConfig(() => {
		calls++;
	});
	sdk.onConfig(() => {
		throw new Error("a listener that throws must not break the others");
	});
	const realError = console.error;
	console.error = () => {};
	assert.equal(sdk.config("speed", 1), 1, "the fallback until values arrive");
	sdk.init({ key: game.key, version: "1.0.0", endpoint: ENDPOINT });
	await sdk.ready;
	console.error = realError;
	assert.equal(calls, 1);
	stop();
	const mine = sdk.variant("pace");
	assert.ok(["control", "fast"].includes(mine ?? ""));
	assert.equal(sdk.config("speed", 1), mine === "fast" ? 3 : 2, "a variant's values override the base config");
	assert.equal(sdk.config("greeting", ""), "hi");
	assert.equal(sdk.config("missing", "fallback"), "fallback");
	assert.equal(sdk.variant("not-running"), null);

	await drain();
	sdk.design("x");
	await sdk.flush();
	assert.deepEqual(
		net.posts.map((p) => p.body.ab),
		[{ pace: mine }, undefined],
		"reported with the first batch only",
	);
	const asg = (
		await env.DB.prepare("SELECT experiment, variant, install_id FROM assignments WHERE project_id = ?")
			.bind(game.id)
			.all()
	).results;
	assert.deepEqual(asg, [{ experiment: "pace", variant: mine, install_id: page.storage.get("mw_id") }]);

	// The next launch, offline: the saved copy is used, the variant is the same, and ready still resolves.
	net.mode = "offline";
	const offline = await load();
	offline.init({ key: game.key, version: "1.0.0", endpoint: ENDPOINT });
	assert.equal(offline.variant("pace"), mine);
	assert.equal(offline.config("greeting", ""), "hi");
	await offline.ready;
});

test("variants are handed out by weight", async () => {
	const cached = JSON.stringify({
		v: 1,
		values: {},
		experiments: [
			{
				id: "pace",
				variants: [
					{ name: "control", weight: 3, values: {} },
					{ name: "fast", weight: 1, values: {} },
				],
			},
		],
	});
	net.mode = "offline";
	let fast = 0;
	for (let i = 0; i < 400; i++) {
		browser({ "mw_cfg:pk_x": cached, mw_id: `install-${i}` });
		const sdk = await load();
		sdk.init({ key: "pk_x", version: "1.0.0", endpoint: ENDPOINT });
		if (sdk.variant("pace") === "fast") fast++;
	}
	await drain();
	assert.ok(fast > 70 && fast < 130, `about a quarter should be in "fast", got ${fast} of 400`);
});

// --- performance: web vitals and frame rate

// The browser's measuring tools, faked: observers the test can feed entries to, and frames it can run by hand.
function browserPerformance({
	types = ["largest-contentful-paint", "paint", "layout-shift", "event"],
	navigation = { responseStart: 180.4, loadEventEnd: 1250 } as { responseStart: number; loadEventEnd: number } | null,
} = {}) {
	const real = {
		PO: globalThis.PerformanceObserver,
		entries: performance.getEntriesByType.bind(performance),
		raf: globalThis.requestAnimationFrame as typeof requestAnimationFrame | undefined,
	};
	type Seen = { type: string; buffered?: boolean };
	const observers: Record<string, { cb: (list: { getEntries(): object[] }) => void; options: Seen }> = {};
	let next: ((time: number) => void) | null = null;
	Object.assign(globalThis, {
		PerformanceObserver: class {
			static supportedEntryTypes = types;
			cb: (list: { getEntries(): object[] }) => void;
			constructor(cb: (list: { getEntries(): object[] }) => void) {
				this.cb = cb;
			}
			observe(o: Seen) {
				observers[o.type] = { cb: this.cb, options: o };
			}
		},
		requestAnimationFrame: (cb: (time: number) => void) => {
			next = cb;
			return 1;
		},
	});
	Object.assign(performance, {
		getEntriesByType: (type: string) => (type === "navigation" && navigation ? [navigation] : []),
	});
	return {
		observers,
		emit: (type: string, ...entries: object[]) => observers[type].cb({ getEntries: () => entries }),
		frames: (...times: number[]) => {
			for (const t of times) {
				const cb = next;
				next = null;
				cb?.(t);
			}
		},
		restore: () => {
			Object.assign(globalThis, { PerformanceObserver: real.PO });
			Object.assign(performance, { getEntriesByType: real.entries });
			if (real.raf) Object.assign(globalThis, { requestAnimationFrame: real.raf });
			else Reflect.deleteProperty(globalThis, "requestAnimationFrame");
		},
	};
}
const perfRows = async (id: string) =>
	Object.fromEntries((await stored(id)).filter((r) => r.type === "perf").map((r) => [r.name, r.value]));

test("web vitals and frame rate are measured by the browser and sent once, when the page is first hidden", async () => {
	const game = await newGame();
	const b = browserPerformance();
	try {
		await start(game);
		assert.deepEqual(Object.keys(b.observers).sort(), ["event", "largest-contentful-paint", "layout-shift", "paint"]);
		assert.ok(
			Object.values(b.observers).every((o) => o.options.buffered),
			"entries from before init are still read",
		);
		b.emit("paint", { name: "first-paint", startTime: 300 }, { name: "first-contentful-paint", startTime: 412.6 });
		b.emit("largest-contentful-paint", { startTime: 900 }, { startTime: 1840.2 }); // the last candidate is the one that counts
		// Two bursts of layout shift; the worse one is the score. A shift right after input is the player's own doing.
		b.emit(
			"layout-shift",
			{ startTime: 1000, value: 0.05 },
			{ startTime: 1500, value: 0.04 },
			{ startTime: 9000, value: 0.2, hadRecentInput: true },
			{ startTime: 20000, value: 0.03 },
		);
		b.emit(
			"event",
			{ duration: 500 },
			{ interactionId: 7, duration: 64 },
			{ interactionId: 8, duration: 216 },
			{ interactionId: 9, duration: 48 },
		);
		// 61 smooth frames (16 ms apart), then one that took 200 ms.
		b.frames(...Array.from({ length: 62 }, (_, i) => 1000 + i * 16), 1000 + 61 * 16 + 200);
		hide();
		await drain();
		assert.deepEqual(await perfRows(game.id), {
			fcp: 412.6,
			lcp: 1840.2,
			cls: 0.09,
			inp: 216,
			ttfb: 180.4,
			load: 1250,
			fps: 52.721,
			slow_frames: 1.613,
		});

		// Coming back and leaving again: the page-load numbers are not sent twice, the frame rate of the new stretch is.
		show();
		b.frames(...Array.from({ length: 62 }, (_, i) => 50000 + i * 10));
		hide();
		await drain();
		const rows = (await stored(game.id)).filter((r) => r.type === "perf");
		assert.equal(rows.filter((r) => r.name === "lcp").length, 1);
		assert.deepEqual(
			rows.filter((r) => r.name === "fps").map((r) => r.value),
			[52.721, 100],
			"the time spent hidden is not counted as one long frame",
		);
		assert.ok(
			net.posts.every((p) => p.status === 204),
			"the Worker accepts every measurement",
		);
	} finally {
		b.restore();
	}
});

test("only what the browser can measure is sent, and performance: false sends none of it", async () => {
	const game = await newGame();
	let b = browserPerformance({ types: ["paint"], navigation: null });
	try {
		await start(game);
		assert.deepEqual(Object.keys(b.observers), ["paint"]);
		b.emit("paint", { name: "first-contentful-paint", startTime: 300 });
		b.frames(1, 2, 3); // too few frames to call a frame rate
		hide();
		await drain();
		assert.deepEqual(await perfRows(game.id), { fcp: 300 }, "no layout-shift support means no score, not a score of 0");
	} finally {
		b.restore();
	}

	browser();
	const other = await newGame();
	b = browserPerformance();
	try {
		await start(other, { performance: false });
		assert.deepEqual(Object.keys(b.observers), []);
		hide();
		await drain();
		assert.deepEqual(await perfRows(other.id), {});
		assert.deepEqual(
			(await stored(other.id)).map((r) => r.type),
			["session_start", "session_end"],
		);
	} finally {
		b.restore();
	}
});

test("every SDK event call queues optional fields and drops invalid fields", async () => {
	const sdk = await start(await newGame());
	net.mode = "offline";
	const fields = { hero: "mage", lvl: 3, boss: true };
	sdk.progress("stage", "complete", 1, fields);
	sdk.design("pick", 1, fields);
	sdk.purchase("pack", 1, "USD", undefined, fields);
	sdk.earn("coins", 1, undefined, fields);
	sdk.spend("coins", 1, undefined, fields);
	sdk.ad("ad", "show", undefined, fields);
	sdk.error("boom", undefined, fields);
	const queued = JSON.parse(savedQueue() ?? "[]") as { fields?: Record<string, unknown> }[];
	assert.equal(queued.length, 7);
	for (const event of queued) assert.deepEqual(event.fields, fields);
	sdk.design("refused", 1, { "bad key": 1 });
	sdk.design("refused", 1, { k: Infinity });
	sdk.design("refused", 1, Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, i])));
	assert.equal((JSON.parse(savedQueue() ?? "[]") as unknown[]).length, 7);
	assert.equal(warnings.length, 3);
});

test("field strings are cleaned and capped before queueing, without retaining caller objects", async () => {
	const sdk = await start(await newGame());
	net.mode = "offline";
	const fields = { hero: "mage", text: `  a\n\t${"x".repeat(150)}`, level: 3, boss: true };
	sdk.design("pick", undefined, fields);
	fields.hero = "knight";
	sdk.design("later"); // saves the in-memory queue again after the mutation
	const queued = JSON.parse(savedQueue() ?? "[]") as { fields?: Record<string, unknown> }[];
	assert.deepEqual(queued[0].fields, {
		hero: "mage",
		text: `  a ${"x".repeat(150)}`.slice(0, 100),
		level: 3,
		boss: true,
	});
	assert.equal(fields.text.length, 155, "the caller's string is untouched");
});

test("absent and empty event fields are omitted from the saved queue", async () => {
	const sdk = await start(await newGame());
	net.mode = "offline";
	sdk.design("absent");
	sdk.design("empty", undefined, {});
	const queued = JSON.parse(savedQueue() ?? "[]") as { fields?: Record<string, unknown> }[];
	assert.equal(queued.length, 2);
	for (const event of queued) assert.equal(Object.hasOwn(event, "fields"), false);
});

test("manual error detail follows fields and is cleaned before queueing", async () => {
	const sdk = await start(await newGame());
	net.mode = "offline";
	sdk.error("boom", "critical", { stage: 2 }, "Error\r\n\tat spawn (game.js:1:2)\u0000");
	const queued = JSON.parse(savedQueue() ?? "[]") as {
		detail: string;
		fields: { stage: number };
		status: string;
	}[];
	assert.equal(queued[0].detail, "Error\n\tat spawn (game.js:1:2) ");
	assert.equal(queued[0].status, "critical");
	assert.deepEqual(queued[0].fields, { stage: 2 });
});

test("sdk sends i, p, r, v on the config request, and ?k= on every event post", async () => {
	const { configQuery, eventQuery } = await import("../../sdk/wire.ts");
	const game = await newGame();
	browser({ mw_id: "install-abc12345" });
	const sdk = await load();
	sdk.init({ key: game.key, version: "2.3.4", endpoint: ENDPOINT });
	await sdk.ready;
	assert.equal(net.configs.length, 1);
	const asked = new URLSearchParams(net.configs[0]);
	assert.match(net.configs[0], /^k=[^&]+&i=[^&]+&p=[a-z]+&r=browser&v=2\.3\.4$/, "in this order");
	sdk.design("x");
	await sdk.flush();
	const platform = asked.get("p");
	assert.ok(isPlatform(platform), `${platform} is a platform`);
	assert.equal(platform, net.posts[0]?.body.platform, "the config request names the platform the batches name");
	assert.equal(
		net.configs[0],
		configQuery({
			key: game.key,
			install: "install-abc12345",
			platform,
			runtime: "browser",
			version: "2.3.4",
		}),
	);

	sdk.design("x");
	await sdk.flush();
	hide();
	await drain();
	assert.ok(net.posts.length >= 1);
	for (const p of net.posts) assert.equal(p.query, eventQuery(game.key), `${p.via} post carries the key`);
});

// --- the install id, for a player asking for their data to be erased

test("installId() is the id every batch carries, kept across restarts, and opting out doesn't change it", async () => {
	const game = await newGame();
	const before = await load();
	const early = before.installId();
	assert.match(early, /^[0-9a-f]{32}$/, "there is one before init, so a settings screen can show it");
	const sdk = await start(game);
	sdk.design("hello");
	await sdk.flush();
	assert.equal(sdk.installId(), early);
	assert.deepEqual([...new Set((await stored(game.id)).map((r) => r.install_id))], [early]);
	sdk.optOut();
	assert.equal(sdk.installId(), early, "an opted-out player can still ask for what was sent to be erased");
	sdk.optOut(false);
	assert.equal((await start(game)).installId(), early, "the same after a restart");
});

test("installId() stays the same within a page when storage refuses to keep it", async () => {
	Object.assign(globalThis, {
		localStorage: {
			getItem: () => {
				throw new Error("SecurityError");
			},
			setItem: () => {
				throw new Error("SecurityError");
			},
			removeItem: () => {},
		},
	});
	const game = await newGame();
	const sdk = await start(game);
	const id = sdk.installId();
	sdk.design("private");
	await sdk.flush();
	assert.equal(sdk.installId(), id);
	assert.deepEqual([...new Set((await stored(game.id)).map((r) => r.install_id))], [id]);
});
