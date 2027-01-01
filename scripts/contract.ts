// Writes sdk/contract.json: the TS SDK's contract (sdk/wire.ts) in a form the other SDKs can read. The Rust, Swift,
// Godot and C++ tests load it and fail when they disagree with any value or case in it, so a change to the contract
// can't land in the TS SDK alone.
//   node scripts/contract.ts      (pnpm run contract)
// The cases' inputs are written here; their expected answers are the TS SDK's own, computed when the file is written.

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import {
	AUTOMATED,
	cleanDetail,
	cleanMessage,
	configQuery,
	EVENT_TYPES,
	type Experiment,
	eventQuery,
	FLUSH_INTERVAL_MS,
	LEGACY_BODY_BYTES,
	leadingRun,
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
	PERF_BOOT,
	PERF_MEMORY,
	PLATFORMS,
	problem,
	queueOverflow,
	RETRY_MAX_MS,
	RUNTIMES,
	retryTicks,
	SDK_ID,
	SEQ_RULE,
	STATUS,
	STORAGE,
	sourceOf,
	variantFor,
} from "../sdk/wire.ts";

type Event = {
	type: string;
	name?: string;
	status?: string;
	value?: number;
	item?: string;
	currency?: string;
	fields?: unknown;
	detail?: unknown;
	n?: unknown;
};

// One event per branch of problem(), and the edges of each rule. (NaN and infinity can't be written in JSON: each
// SDK tests those in its own unit tests.)
const EVENTS: Event[] = [
	{ type: "design", name: "x", detail: "stack" },
	{ type: "error", name: "boom", detail: 1 },
	{ type: "error", name: "boom", detail: null },
	{ type: "error", name: "boom", detail: "" },
	{ type: "error", name: "boom", detail: "Error\n\tat spawn (game.js:1:2)" },
	{
		type: "design",
		name: "x",
		fields: Object.fromEntries(Array.from({ length: MAX_FIELDS + 1 }, (_, i) => [`k${i}`, i])),
	},
	{ type: "design", name: "x", fields: Object.fromEntries(Array.from({ length: MAX_FIELDS }, (_, i) => [`k${i}`, i])) },
	{ type: "design", name: "x", fields: { "bad key": 1 } },
	{ type: "design", name: "x", fields: { k: { nested: 1 } } },
	{ type: "design", name: "x", fields: null },
	{ type: "design", name: "x", fields: [] },
	{ type: "design", name: "x", fields: { hero: "mage", lvl: 3, boss: true } },
	{ type: "design", name: "x", fields: { hero: "x".repeat(200), empty: "", flag: false } },
	{ type: "error", name: "boom", fields: { hero: "mage" } },
	{ type: "design", name: "x", fields: {} },
	{ type: "session_start" },
	{ type: "design", name: "x", n: 0 },
	{ type: "design", name: "x", n: 7 },
	{ type: "design", name: "x", n: 9007199254740991 },
	{ type: "design", name: "x", n: 9007199254740992 },
	{ type: "design", name: "x", n: -1 },
	{ type: "design", name: "x", n: 1.5 },
	{ type: "design", name: "x", n: "1" },
	{ type: "design", name: "x", n: null },
	{ type: "session_end", value: 1200 },
	{ type: "teleport" },
	{ type: "" },
	{ type: "design", name: "shop:open" },
	{ type: "design", name: "boss:damage", value: 120 },
	{ type: "design", name: "a.b_c:d/e-f" },
	{ type: "design", name: "x".repeat(64) },
	{ type: "design", name: "x".repeat(65) },
	{ type: "design", name: "" },
	{ type: "design", name: "bad name!" },
	{ type: "design", name: "zażółć" },
	{ type: "design" },
	{ type: "design", name: "x", item: "fine_item" },
	{ type: "design", name: "x", item: "bad item!" },
	{ type: "design", name: "x", value: -3.5 },
	{ type: "progress", name: "level-1", status: "start" },
	{ type: "progress", name: "level-1", status: "complete", value: 980 },
	{ type: "progress", name: "level-1", status: "fail" },
	{ type: "progress", name: "level-1", status: "won" },
	{ type: "progress", name: "level-1" },
	{ type: "business", name: "coin_pack", value: 1.99, currency: "USD", item: "shop" },
	{ type: "business", name: "coin_pack", value: 0, currency: "EUR" },
	{ type: "business", name: "coin_pack", value: -1, currency: "USD" },
	{ type: "business", name: "coin_pack", currency: "USD" },
	{ type: "business", name: "coin_pack", value: 1, currency: "usd" },
	{ type: "business", name: "coin_pack", value: 1, currency: "DOLLARS" },
	{ type: "business", name: "coin_pack", value: 1 },
	{ type: "resource", name: "coins", status: "source", value: 50, item: "level_reward" },
	{ type: "resource", name: "coins", status: "sink", value: 200, item: "powerup" },
	{ type: "resource", name: "coins", status: "source", value: 0 },
	{ type: "resource", name: "coins", status: "sink", value: -5 },
	{ type: "resource", name: "coins", status: "sink" },
	{ type: "resource", name: "coins", status: "gift", value: 5 },
	{ type: "ad", name: "level_end", status: "show", value: 0.01, item: "admob" },
	{ type: "ad", name: "level_end", status: "reward" },
	{ type: "ad", name: "level_end", status: "skip" },
	{ type: "error", name: "Boss fight crashed" },
	{ type: "error", name: "Boss fight crashed", status: "critical" },
	{ type: "error", name: "Boss fight crashed", status: "fatal" },
	{ type: "error", name: "" },
	{ type: "error", name: " \n\t" },
	{ type: "error", name: "has spaces and symbols! (fine for errors)" },
	{ type: "error" },
	{ type: "perf", name: "fps", value: 59.9 },
	{ type: "perf", name: "fps", value: 0 },
	{ type: "perf", name: "fps", value: -1 },
	{ type: "perf", name: "fps" },
];

const INSTALLS = [
	"0f3a9c2e7b1d4a6f8e2c0b9d7a5f3e1c",
	"a1b2c3d4e5f60718293a4b5c6d7e8f90",
	"ffffffffffffffffffffffffffffffff",
];
const EXPERIMENTS: Experiment[] = [
	{
		id: "level6_difficulty",
		variants: [
			{ name: "control", weight: 50 },
			{ name: "easier", weight: 50 },
		],
	},
	{
		id: "shop_layout",
		variants: [
			{ name: "grid", weight: 1 },
			{ name: "list", weight: 1 },
			{ name: "carousel", weight: 1 },
		],
	},
	{
		id: "rollout",
		variants: [
			{ name: "off", weight: 90 },
			{ name: "on", weight: 10 },
		],
	},
	{
		id: "nobody_yet",
		variants: [
			{ name: "first", weight: 0 },
			{ name: "second", weight: 0 },
		],
	},
];

// Queues as runs of [session, version, how many events, each event's bytes], with the batch's own bytes (its JSON with
// no events); expected: the sizes of the batches they are sent in.
const QUEUES: { overhead: number; queue: [string, string, number, number][] }[] = [
	{ overhead: 200, queue: [["s1", "1.0.0", 3, 100]] },
	{ overhead: 200, queue: [["s1", "1.0.0", MAX_EVENTS, 100]] },
	{ overhead: 200, queue: [["s1", "1.0.0", 250, 100]] },
	{
		overhead: 200,
		queue: [
			["s1", "1.0.0", 2, 100],
			["s2", "1.0.0", 3, 100],
		],
	},
	{
		overhead: 200,
		queue: [
			["s1", "1.0.0", 2, 100],
			["s1", "1.0.1", 1, 100],
		],
	},
	{
		overhead: 200,
		queue: [
			["s1", "1.0.0", 1, 100],
			["s2", "1.0.0", 1, 100],
			["s1", "1.0.0", 1, 100],
		],
	},
	// Bytes: 59 events of 1,000 fit with 200 of overhead; exactly the budget fits, one byte more doesn't; an event over
	// the budget goes alone, before or after others.
	{ overhead: 200, queue: [["s1", "1.0.0", 100, 1000]] },
	{ overhead: 1, queue: [["s1", "1.0.0", 20, 5999]] },
	{ overhead: 2, queue: [["s1", "1.0.0", 20, 5999]] },
	{
		overhead: 200,
		queue: [
			["s1", "1.0.0", 1, 70_000],
			["s1", "1.0.0", 3, 100],
		],
	},
	{
		overhead: 200,
		queue: [
			["s1", "1.0.0", 2, 100],
			["s1", "1.0.0", 1, 70_000],
		],
	},
];

const batchSizes = ({ overhead, queue: runs }: (typeof QUEUES)[number]) => {
	let queue = runs.flatMap(([s, v, n, bytes]) => Array.from({ length: n }, () => ({ s, v, bytes })));
	const sizes: number[] = [];
	while (queue.length) {
		const n = leadingRun(queue, overhead);
		sizes.push(n);
		queue = queue.slice(n);
	}
	return sizes;
};

// Saved queues as runs of [how many events, each event's bytes], oldest first; expected: how many of the oldest go.
const SAVED: [number, number][][] = [
	[[3, 100]],
	[[MAX_QUEUE + 1, 10]],
	[[MAX_QUEUE + 20, 3000]],
	[
		[1, 499_998],
		[1, 499_999],
	],
	[[2, 499_999]],
	[[3, 400_000]],
	[
		[1, 900_000],
		[200, 1000],
	],
	[[1, MAX_QUEUE_BYTES]],
];

// Ids an SDK's own must match, and ids it must not: the Worker ignores a bad one, so only the ports' own are checked.
const SDK_IDS = ["ts/1.0.0", "rust/0.3.1", "swift/1.0.0", "godot/1.2.3-rc.1+b5", "cpp/1.0.0", `cpp/${"1".repeat(20)}`];
const BAD_SDK_IDS = ["", "ts", "ts/", "ruby/1.0.0", "TS/1.0.0", "ts/1 0", `ts/${"1".repeat(21)}`, "ts/1.0.0/x"];

const FIELDS_NOTE =
	"takes optional fields; Swift fields: [String: MaywindField]? = nil; Godot fields: Dictionary = {}; Rust fields: Option<&Fields>; C const maywind_fields *fields; C++ const Fields *fields = nullptr";

/** The calls each SDK has, by its own name. `-` where an SDK has none; a call the TS SDK lacks says why. */
export const API: {
	ts: string;
	rust: string;
	swift: string;
	godot: string;
	cpp: string;
	why?: string;
	note?: string;
}[] = [
	{ ts: "init", rust: "init", swift: "start", godot: "start", cpp: "init" },
	{
		ts: "init.errors",
		rust: "capture_panics",
		swift: "captureExceptions",
		godot: "-",
		cpp: "capture_panics",
		why: "GDScript has no hook for script errors",
		note: "TS init({ errors?: boolean }) defaults true in browsers; Rust and C++ capture_panics() and Swift captureExceptions() opt in to native capture",
	},
	{
		ts: "init.previousKeys",
		rust: "previous_keys",
		swift: "previousKeys",
		godot: "previous_keys",
		cpp: "add_previous_key",
		note: "the game's earlier keys, newest first, for a build with a new key: what the game saved under the first of them that has anything becomes the new key's, unless the new key already has its own. TS moves the queue, config and ab entries (the install id and opt-out are per browser); the others rename the folder maywind/<old key>, or use it where it is when it can't be renamed, and ignore this with a data folder of the game's own. C: maywind_add_previous_key before init, once per key",
	},
	{ ts: "ready", rust: "wait_ready", swift: "ready", godot: "config_ready", cpp: "wait_ready" },
	{ ts: "config", rust: "config", swift: "config", godot: "config", cpp: "config" },
	{ ts: "onConfig", rust: "on_config", swift: "onConfig", godot: "config_changed", cpp: "on_config" },
	{ ts: "variant", rust: "variant", swift: "variant", godot: "variant", cpp: "variant" },
	{ ts: "flush", rust: "flush", swift: "flush", godot: "flush", cpp: "flush" },
	{
		ts: "progress",
		rust: "progress",
		swift: "progress",
		godot: "progress",
		cpp: "progress",
		note: `${FIELDS_NOTE}; build with maywind_fields_new, maywind_fields_str, maywind_fields_num, maywind_fields_bool, maywind_fields_free or maywind::Fields`,
	},
	{
		ts: "design",
		rust: "design",
		swift: "design",
		godot: "design",
		cpp: "design",
		note: FIELDS_NOTE,
	},
	{
		ts: "purchase",
		rust: "purchase",
		swift: "purchase",
		godot: "purchase",
		cpp: "purchase",
		note: FIELDS_NOTE,
	},
	{
		ts: "earn",
		rust: "earn",
		swift: "earn",
		godot: "earn",
		cpp: "earn",
		note: FIELDS_NOTE,
	},
	{
		ts: "spend",
		rust: "spend",
		swift: "spend",
		godot: "spend",
		cpp: "spend",
		note: FIELDS_NOTE,
	},
	{
		ts: "ad",
		rust: "ad",
		swift: "ad",
		godot: "ad",
		cpp: "ad",
		note: FIELDS_NOTE,
	},
	{
		ts: "error",
		rust: "error",
		swift: "error",
		godot: "error",
		cpp: "error",
		note: `${FIELDS_NOTE}; optional detail; TS error(message, severity = "error", fields?, detail?) keeps existing callers working`,
	},
	{
		ts: "playable",
		rust: "playable",
		swift: "playable",
		godot: "playable",
		cpp: "playable",
		note: "sends one perf event `boot` (milliseconds since init or start, monotonic clock) per session; a new session measures from its own start",
	},
	{
		ts: "-",
		rust: "memory",
		swift: "memory",
		godot: "memory",
		cpp: "memory",
		why: "browsers don't expose memory reliably",
		note: "memory(mb) sends one perf event `memory_mb` (MB, one decimal); native SDKs also sample it every 60 seconds while a session is active where the platform allows, and start options (C: maywind_set_auto_memory before init) can turn that off",
	},
	{ ts: "optOut", rust: "opt_out", swift: "optOut", godot: "opt_out", cpp: "opt_out" },
	{ ts: "isOptedOut", rust: "is_opted_out", swift: "isOptedOut", godot: "is_opted_out", cpp: "is_opted_out" },
	{
		ts: "installId",
		rust: "install_id",
		swift: "installId",
		godot: "install_id",
		cpp: "install_id",
		note: "the id every batch carries (the wire's install), for a player to quote when asking for erasure; the same while opted out. TS makes it on first use, so it has one before init; before init or start the others have none: Rust None (Option<String>), C++ std::nullopt, C 0 from maywind_install_id(out, cap), Swift nil (String?), Godot an empty String",
	},
	{
		ts: "-",
		rust: "pause",
		swift: "-",
		godot: "-",
		cpp: "pause",
		why: "the page's visibility tells the TS SDK; Swift and Godot hear the app's lifecycle themselves",
	},
	{ ts: "-", rust: "resume", swift: "-", godot: "-", cpp: "resume", why: "as pause" },
	{
		ts: "-",
		rust: "shutdown",
		swift: "-",
		godot: "-",
		cpp: "shutdown",
		why: "pagehide and sendBeacon send the last events from a page; Swift and Godot hear the app quit",
	},
	{
		ts: "-",
		rust: "frame",
		swift: "-",
		godot: "-",
		cpp: "frame",
		why: "requestAnimationFrame counts a page's frames; Swift uses CADisplayLink, Godot its own _process",
	},
];

// Who is asking for config: inputs with characters that need encoding, and plain ones.
const CONFIG_ASKS: Parameters<typeof configQuery>[0][] = [
	{ key: "pk_abc123", install: "install-abc1", platform: "ios", runtime: "app", version: "1.2.3" },
	{
		key: "pk a&b=c",
		install: "0123456789abcdef",
		platform: "other",
		runtime: "browser",
		version: "1.0.0+build.5-rc_1",
	},
	{ key: "pk_é/?#", install: "a-b_c-d_e1", platform: "visionos", runtime: "app", version: "2.0" },
	{ key: "pk_!'()*~", install: "install-abc1", platform: "linux", runtime: "app", version: "1.0.0" },
];
// Failed sends in a row, and the flush interval in milliseconds.
const RETRIES: [failures: number, intervalMs: number][] = [
	[0, 10_000],
	[1, 10_000],
	[2, 10_000],
	[4, 10_000],
	[5, 10_000],
	[40, 10_000],
	[3, 3000],
	[9, 3000],
	[3, 90_000],
	[5, 600_000],
];
// User agents: programs, then a player's browser and a phone by Cubot.
const USER_AGENTS = [
	"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
	"Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
	"Mozilla/5.0 (compatible; Baiduspider/2.0)",
	"CCBot/2.0 (https://commoncrawl.org/faq/)",
	"Bot",
	"",
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
	"Mozilla/5.0 (Linux; Android 13; CUBOT P80) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
];
// A first visit: the link's utm_source, the host of the page that linked, and the game's own host.
const VISITS: [campaign: string, referrer: string, host: string][] = [
	["", "", "game.test"],
	["", "www.reddit.com", "game.test"],
	["", "itch.io", "html-classic.itch.zone"],
	["", "www.game.test", "game.test"],
	["newsletter", "mail.test", "game.test"],
	["  Winter News! 2027 ", "", "game.test"],
	["   ", "itch.io", "game.test"],
	["x".repeat(70), "", "game.test"],
];
const EVENT_KEYS = ["pk_abc123", "pk a&b=c", "pk_é/?#", "pk_!'()*~"];

/** Each port's test that calls every function the API table gives it. A port joins this list when it lands. */
export const PORT_API_TESTS: Partial<Record<"rust" | "swift" | "godot" | "cpp", string>> = {
	rust: "sdk/rust/tests/api.rs",
	swift: "sdk/swift/Tests/MaywindTests/APITests.swift",
	godot: "sdk/godot/test/api_test.gd",
	cpp: "sdk/cpp/tests/api.cpp",
};

export function contract() {
	return {
		note: "Written by scripts/contract.ts from sdk/wire.ts. Don't edit it: change sdk/wire.ts and run `pnpm run contract`.",
		paths: PATHS,
		platforms: [...PLATFORMS],
		runtimes: [...RUNTIMES],
		automated: {
			pattern: AUTOMATED.source,
			cases: USER_AGENTS.map((input) => ({ input, expect: AUTOMATED.test(input) })),
		},
		source: VISITS.map(([campaign, referrer, host]) => ({
			campaign,
			referrer,
			host,
			expect: sourceOf(campaign, referrer, host),
		})),
		eventTypes: EVENT_TYPES,
		named: NAMED,
		status: STATUS,
		name: NAME.source,
		maxEvents: MAX_EVENTS,
		maxExperiments: MAX_EXPERIMENTS,
		maxFields: MAX_FIELDS,
		maxFieldText: MAX_FIELD_TEXT,
		maxBodyBytes: MAX_BODY_BYTES,
		legacyBodyBytes: LEGACY_BODY_BYTES,
		configQuery: CONFIG_ASKS.map((ask) => ({ ...ask, expect: configQuery(ask) })),
		eventQuery: EVENT_KEYS.map((key) => ({ key, expect: eventQuery(key) })),
		maxQueue: MAX_QUEUE,
		maxMessage: MAX_MESSAGE,
		maxDetail: MAX_DETAIL,
		cleanMessage: [
			"/Users/bob/ ".repeat(Math.floor((2 * MAX_MESSAGE - 12) / 12)).padEnd(2 * MAX_MESSAGE - 12, " ") +
				"/Users/alice/game.ts more",
			`https://game.test/${"a".repeat(612)}`,
			"see https://x.test/a?\u0301token=secret end",
			"see https://x.test/a#\u0301frag end",
			"see https://x.test/a?\u200d\u2026 end",
			"open /Users/ana",
			"\u200bboom\u200b",
			"\u00a0 boom \ufeff",
		].map((input) => ({ input, expect: cleanMessage(input) })),
		cleanDetail: [
			"Error\r\n\tat spawn (game.js:1:2)\u0000\rnext\u2028last\u2029end",
			"\t\n\u0001\u007f\u0085",
			"x".repeat(MAX_DETAIL + 1),
			"https://game.test/a?token=secret#frag)",
			"custom://host/a#frag next",
			"file:///C:/Users/alice/Users/bob/x.ts",
			"https://x/a?q=secret\u0085after",
			"https://x/a?q=secret\ufeffafter",
			"C:\\Users\\alice\\game.ts",
			"D:/Users/bob/game.ts",
			"/Users/alice/game.ts",
			"/home/bob/game.ts",
			"file:///C:/Users/alice/game.ts?key=secret#frag",
			"file:///Users/bob/game.ts#frag",
			"at spawn (https://game.test/index.js?key=private#frag)\n/home/alice/game.ts",
			"/Users/bob/ ".repeat(Math.floor((2 * MAX_DETAIL - 12) / 12)).padEnd(2 * MAX_DETAIL - 12, " ") +
				"/Users/alice/game.ts more",
			"see https://x.test/a?\u0301token=secret end",
			"see https://x.test/a#\u0301frag end",
			"see https://x.test/a?\u200d\u2026 end",
			"C:\\Users\\John Smith\\AppData\\x",
			"open /Users/ana",
			"'/home/ana'",
			'"/Users/ana" (C:\\Users\\ana) /home/ana\tnext',
			"https://user:pass@x.test/a",
			"https://user:p@ss@x.test/a?k=1 ftp://anon@host/b",
			"https://x.test/a@b",
			"https://user:pa#ss@x.test/a",
			"https://u:p?q@x.test/a?t=1",
			"https://u:p)q@x.test/a",
			"https://x.test/a?b=c@d",
			// R2-38: an @ in the authority at or after its first ? or # can't be told apart from a query, so the
			// whole URL becomes scheme://redacted.
			"https://x.test?email=ana@mail.test&token=SECRET",
			"https://x.test#state=a@b&access_token=SECRET",
			"https://x.test?e=a@b/c&t=SECRET",
			"(see https://x.test?e=a@b&sig=SECRET)",
			"https://[::1]?e=a@b&t=SECRET",
			"https://x.test\\?e=a@b&t=SECRET",
			"ws://u:p@h?x@y&t=SECRET",
			"https://user:pw@[::1]:8080/a?t=1",
			"(see https://user:pw@x.test/a)",
			// A / in the query or fragment of a path-less URL doesn't start a path.
			"https://x.test?next=/a&t=SECRET",
			"https://x.test#/a&t=SECRET",
			"https://u:p@x.test?next=/a&t=SECRET",
			// The path runs to whitespace: a ) in it can't end the URL before its query.
			"https://x.test/a(b)?t=SECRET",
			"https://x.test/a)?t=SECRET",
			"(see https://x.test/a?t=1)",
			// R2-39: before the query, a scheme ends the URL and starts a new one, redacted on its own; after the
			// query nothing splits.
			"https://x.test/a,https://u:SECRET@y.test/b",
			'["https://x.test/a","https://u:SECRET@y.test/b"]',
			'{"a":"https://x.test","b":"https://u:SECRET@y.test/q"}',
			'<a href="https://x.test/">https://u:SECRET@y.test/</a>',
			"url=https://x.test/a&proxy=http://u:SECRET@p.test:8080",
			"https://web.archive.org/web/2020/https://u:SECRET@y.test/",
			"https://x.test/a,https://u:SECRET@y.test/b?q=1",
			"https://x.test/a?next=https://y.test/b&t=SECRET",
			"https://x.test/a\u00adhttps://u:SECRET@y.test/b",
			"https://x.test/a\u200bhttps://u:SECRET@y.test/b",
			"https://x.test/a\u2060https://u:SECRET@y.test/b",
			"https://https://u:SECRET@y.test",
			"https://x.test/1a+b.c-d://u:SECRET@y",
			`https://x.test/${"a".repeat(40)}://u:SECRET@y.test/`,
			"https://x.test/a,\u212a://u:p@y",
			// Only ASCII letters make a scheme: not the Kelvin sign, not the long s.
			"\u212a://u:p@x.test/a?t=SECRET",
			"http\u017f://u:p@x.test/a",
			"f\u0130le:///C:/Users/ana/x",
			"file:///C:/Users/John Smith/game.ts",
			"file:///C:/Users/ana",
			"/Users/ana and /Users/bob/x",
			"C:\\Users\\ana and C:\\Users\\bob\\x",
			`/home/${"a".repeat(64)}/x /home/${"b".repeat(65)}/x`,
			"/Users/ana\nb/x",
			"a\r\n\u0301b\r\ud83c\udffbc",
		].map((input) => ({ input, expect: cleanDetail(input) })),
		flushIntervalMs: FLUSH_INTERVAL_MS,
		retryMaxMs: RETRY_MAX_MS,
		retryTicks: RETRIES.map(([failures, intervalMs]) => ({
			failures,
			intervalMs,
			expect: retryTicks(failures, intervalMs),
		})),
		newSessionAfterMs: NEW_SESSION_AFTER_MS,
		storage: STORAGE,
		seqRule: SEQ_RULE,
		perf: { boot: PERF_BOOT, memory: PERF_MEMORY },
		sdkId: {
			pattern: SDK_ID.source,
			cases: [...SDK_IDS, ...BAD_SDK_IDS].map((input) => ({ input, expect: SDK_ID.test(input) })),
		},
		problem: EVENTS.map((event) => ({ event, expect: problem(event) })),
		assign: INSTALLS.flatMap((install) =>
			EXPERIMENTS.map((experiment) => ({ install, experiment, expect: variantFor(install, experiment) })),
		),
		maxBatchBytes: MAX_BATCH_BYTES,
		maxQueueBytes: MAX_QUEUE_BYTES,
		batches: QUEUES.map((q) => ({ ...q, expect: batchSizes(q) })),
		queueOverflow: SAVED.map((queue) => ({
			queue,
			expect: queueOverflow(queue.flatMap(([n, bytes]) => Array<number>(n).fill(bytes))),
		})),
		api: API,
	};
}

// Written the way `pnpm run format` leaves it, so regenerating needs no formatting pass afterwards.
const formatted = (json: string): string =>
	execFileSync("node_modules/.bin/biome", ["format", "--stdin-file-path=sdk/contract.json"], {
		input: json,
	}).toString();

if (import.meta.main) writeFileSync("sdk/contract.json", formatted(`${JSON.stringify(contract(), null, "\t")}\n`));
