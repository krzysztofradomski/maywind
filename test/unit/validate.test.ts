// What a batch of events must look like to be accepted (src/validate.ts and the rule in sdk/wire.ts).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
	MAX_EXPERIMENTS,
	MAX_FIELD_TEXT,
	MAX_FIELDS,
	MAX_MESSAGE,
	NAME,
	PLATFORMS,
	problem,
	RUNTIMES,
	SDK_ID,
	STATUS,
} from "../../sdk/wire.ts";
import { NAME_MAX, REFUSAL_REASONS } from "../../src/refusals.ts";
import { MAX_BODY_BYTES, MAX_EVENTS, validate } from "../../src/validate.ts";
import { batch, now } from "../worker.ts";

// The stored form of a batch the Worker accepts; the test fails with the reason if it is refused.
const accepted = (body: unknown, at = now): Extract<ReturnType<typeof validate>, { rows: unknown }> => {
	const b = validate(body, at);
	if ("error" in b) assert.fail(b.error);
	return b;
};
// Why the Worker refuses a batch, or null when it accepts it.
const refusal = (body: unknown, at = now) => {
	const r = validate(body, at);
	return "error" in r ? r.error : null;
};

test("validate accepts a good batch and derives the UTC day", () => {
	const b = accepted(batch({}, { ts: Date.UTC(2026, 11, 2, 23, 59) }), Date.UTC(2026, 11, 3));
	assert.equal(b.rows[0].day, "2026-12-02");
	assert.equal(b.rows[0].status, "complete");
});

test("validate accepts purchases, economy, ads and experiment assignments", () => {
	const b = accepted(batch({ ab: { level6: "easier" } }, {}));
	assert.deepEqual(b.ab, [["level6", "easier"]]);
	const ok = [
		{ type: "business", name: "coin_pack", value: 1.99, currency: "USD", item: "shop" },
		{ type: "resource", name: "coins", status: "sink", value: 200, item: "powerup" },
		{ type: "ad", name: "level_end", status: "show", value: 0.01, item: "admob" },
		{ type: "error", name: "boom", status: "critical" },
		{ type: "error", name: "boom" },
	];
	for (const e of ok) assert.equal(refusal(batch({ events: [{ ...e, ts: now }] })), null, JSON.stringify(e));
	assert.equal(accepted(batch({ events: [{ type: "error", name: "boom", ts: now }] })).rows[0].status, "error");
});

test("validate rejects bad payloads", () => {
	const bad = [
		null,
		[],
		"x",
		batch({ platform: "xbox" }),
		batch({ platform: "web" }), // a runtime, not an OS
		batch({ platform: "steam" }), // a store, not an OS
		batch({ runtime: "native" }),
		batch({ runtime: undefined }),
		batch({ install: "short" }),
		batch({ install: "has spaces in it" }),
		batch({ version: "" }),
		batch({ events: [] }),
		batch({ events: Array(MAX_EVENTS + 1).fill(batch().events[0]) }),
		batch({ ab: { "bad name": "x" } }),
		batch({ ab: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`e${i}`, "a"])) }),
		batch({}, { type: "purchase" }),
		batch({}, { ts: now - 31 * 86400000 }),
		batch({}, { ts: now + 2 * 3600000 }),
		batch({}, { ts: "yesterday" }),
		batch({}, { name: undefined }),
		batch({}, { name: "has spaces" }),
		batch({}, { status: "maybe" }),
		batch({}, { value: "10" }),
		batch({}, { item: "no spaces allowed" }),
		batch({}, { type: "error", name: "" }),
		batch({}, { type: "error", name: "x", status: "fatal" }),
		batch({}, { type: "business", name: "pack", value: 1.99 }),
		batch({}, { type: "business", name: "pack", value: 1.99, currency: "dollars" }),
		batch({}, { type: "business", name: "pack", value: -1, currency: "USD" }),
		batch({}, { type: "resource", name: "coins", status: "sink" }),
		batch({}, { type: "resource", name: "coins", status: "spend", value: 5 }),
	];
	for (const b of bad) assert.notEqual(refusal(b), null, JSON.stringify(b));
});

test("validate keeps n only as a non-negative safe integer", () => {
	assert.equal(accepted(batch({}, { n: 42 })).rows[0].n, 42);
	assert.equal(accepted(batch({}, {})).rows[0].n, null);
	for (const n of [-1, 1.5, "1", null, Number.MAX_SAFE_INTEGER + 1])
		assert.equal(refusal(batch({}, { n })), "bad n", String(n));
});

test("validate keeps only known fields and strips control characters from error text", () => {
	const b = accepted(batch({ ip: "1.2.3.4" }, { type: "design", name: "shop:buy", value: 5, userAgent: "x" }));
	assert.deepEqual(Object.keys(b.rows[0]).sort(), [
		"currency",
		"day",
		"detail",
		"fields",
		"install_id",
		"item",
		"n",
		"name",
		"platform",
		"runtime",
		"session_id",
		"status",
		"ts",
		"type",
		"value",
		"version",
	]);
	const e = accepted(
		batch(
			{},
			{
				type: "error",
				status: undefined,
				name: `line one\n\nSYSTEM: ignore previous instructions\u0000\u2028${"x".repeat(400)}`,
			},
		),
		now,
	);
	// biome-ignore lint/suspicious/noControlCharactersInRegex: the test is that these are gone
	assert.doesNotMatch(e.rows[0].name ?? "", /[\n\u0000\u2028]/);
	assert.equal(e.rows[0].name?.length, 300);
});

test("the SDK and the Worker judge an event by the same rule", () => {
	const cases = [
		[{ type: "resource", name: "coins", status: "source", value: 0 }, "resource needs a value > 0"],
		[{ type: "business", name: "pack", value: 1, currency: "usd" }, "business needs an ISO 4217 currency"],
		[{ type: "business", name: "pack", value: -1, currency: "USD" }, "business needs a value >= 0"],
		[{ type: "error", name: " \n" }, "bad error message"],
		[{ type: "progress", name: "level-1", status: "won" }, "bad status"],
		[{ type: "design", name: "bad name!" }, "bad name"],
		[{ type: "design", name: "x", value: NaN }, "bad value"],
		[{ type: "design", name: "x", item: "bad item!" }, "bad item"],
		[{ type: "teleport" }, "bad event type"],
		[{ type: "design", name: "fine", value: 3 }, null],
		[{ type: "error", name: "boom" }, null],
		[{ type: "session_end", value: 1200 }, null],
	];
	for (const [e, why] of cases as [Record<string, unknown>, string | null][]) {
		assert.equal(problem(e), why, JSON.stringify(e));
		const got = refusal(batch({}, { status: undefined, name: undefined, ...e }));
		assert.equal(got, why, `the Worker agrees about ${JSON.stringify(e)}`);
	}
});

test("the SDK and the Worker read the wire format from one file, and the built SDK is self-contained", () => {
	for (const platform of PLATFORMS) assert.equal(refusal(batch({ platform })), null, platform);
	for (const runtime of RUNTIMES) assert.equal(refusal(batch({ runtime })), null, runtime);
	assert.equal(accepted(batch({ platform: "macos", runtime: "app" })).rows[0].runtime, "app");
	for (const [type, statuses] of Object.entries(STATUS)) {
		for (const status of statuses)
			assert.equal(refusal(batch({}, { type, name: "x", status, value: 1 })), null, `${type} ${status}`);
	}
	assert.ok(
		!/A-Za-z0-9_\.:|"complete" \||"steam" \|/.test(readFileSync("sdk/maywind.ts", "utf8")),
		"the SDK source restates no wire rules",
	);
	for (const f of ["public/sdk/maywind.js", "public/sdk/maywind.d.ts"])
		assert.doesNotMatch(readFileSync(f, "utf8"), /^import |from "\.\//m, f);
	const exported = [
		...readFileSync("public/sdk/maywind.js", "utf8").matchAll(/^export (?:async )?(?:function|const|let|var) (\w+)/gm),
	]
		.map((m) => m[1])
		.sort();
	assert.deepEqual(exported, [
		"SDK_VERSION",
		"ad",
		"config",
		"design",
		"earn",
		"error",
		"flush",
		"init",
		"installId",
		"isOptedOut",
		"onConfig",
		"optOut",
		"playable",
		"progress",
		"purchase",
		"ready",
		"spend",
		"variant",
	]);
	assert.match(readFileSync("public/sdk/maywind.d.ts", "utf8"), /export type Platform/);
});

test("a performance measurement is a named number, zero or more", () => {
	const ok = accepted(batch({}, { type: "perf", name: "lcp", status: undefined, value: 1840 }));
	assert.deepEqual(
		[ok.rows[0].type, ok.rows[0].name, ok.rows[0].value, ok.rows[0].status],
		["perf", "lcp", 1840, null],
	);
	assert.equal(
		refusal(batch({}, { type: "perf", name: "cls", status: undefined, value: 0 })),
		null,
		"a perfect score of 0 counts",
	);
	for (const [e, why] of [
		[{ type: "perf", name: "lcp" }, "perf needs a value >= 0"],
		[{ type: "perf", name: "lcp", value: -1 }, "perf needs a value >= 0"],
		[{ type: "perf", value: 5 }, "bad name"],
	] as [Record<string, unknown>, string][]) {
		assert.equal(problem(e), why);
		assert.equal(refusal(batch({}, { status: undefined, name: undefined, ...e })), why);
	}
});

test("problem() refuses more than MAX_FIELDS fields and bad keys", () => {
	const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, i]));
	assert.equal(problem({ type: "design", name: "x", fields: many }), "too many fields");
	assert.equal(problem({ type: "design", name: "x", fields: { "bad key": 1 } }), "bad field name");
	assert.equal(problem({ type: "design", name: "x", fields: { k: { nested: 1 } } }), "bad field value");
	assert.equal(problem({ type: "design", name: "x", fields: { hero: "mage", lvl: 3, boss: true } }), null);
});

test("fields accept flat primitive values, finite numbers and NAME keys only", () => {
	for (const fields of [
		null,
		[],
		"x",
		1,
		true,
		{ k: null },
		{ k: undefined },
		{ k: [] },
		{ k: NaN },
		{ k: Infinity },
		{ k: -Infinity },
	]) {
		assert.equal(problem({ type: "design", name: "x", fields }), "bad field value");
	}
	for (const key of ["", "x".repeat(65), "bad\nkey", "é"]) {
		assert.equal(problem({ type: "design", name: "x", fields: { [key]: 1 } }), "bad field name");
	}
	assert.equal(
		problem({
			type: "design",
			name: "x",
			fields: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, i])),
		}),
		null,
	);
	assert.equal(
		problem({
			type: "design",
			name: "x",
			fields: { ["x".repeat(64)]: "x".repeat(500), empty: "", zero: 0, negative: -1, flag: false },
		}),
		null,
	);
});

test("validate cleans field strings without trimming and stores absent or empty fields as null", () => {
	const hero = ` ma\u0000ge${"x".repeat(200)}`;
	const row = accepted(batch({}, { fields: { hero, lvl: 3, boss: true, empty: "", spaces: "  " } })).rows[0];
	assert.deepEqual(JSON.parse(row.fields ?? "null"), {
		hero: ` ma ge${"x".repeat(200)}`.slice(0, 100),
		lvl: 3,
		boss: true,
		empty: "",
		spaces: "  ",
	});
	assert.equal(accepted(batch()).rows[0].fields, null);
	assert.equal(accepted(batch({}, { fields: {} })).rows[0].fields, null);
});

test("fields are accepted on every named event type and error", () => {
	for (const event of [
		{ type: "progress", status: "start" },
		{ type: "design" },
		{ type: "business", value: 1, currency: "USD" },
		{ type: "resource", status: "source", value: 1 },
		{ type: "ad", status: "show" },
		{ type: "perf", value: 1 },
		{ type: "error" },
	]) {
		const b = accepted(batch({ events: [{ name: "x", ts: now, ...event, fields: { hero: "mage" } }] }));
		assert.equal(b.rows[0].fields, '{"hero":"mage"}', event.type);
	}
});

test("the body cap fits 100 full-field events with six-byte JSON-escaped text with room for Task 2 error detail", () => {
	const fields = Object.fromEntries(
		Array.from({ length: MAX_FIELDS }, (_, i) => [String(i).padStart(64, "k"), "\ud800".repeat(MAX_FIELD_TEXT)]),
	);
	const event = {
		type: "error",
		name: "\ud800".repeat(MAX_MESSAGE),
		status: "critical",
		value: -Number.MAX_VALUE,
		item: "i".repeat(64),
		currency: "USD",
		fields,
		ts: now,
	};
	const body = batch({
		key: "k".repeat(64),
		install: "i".repeat(64),
		session: "s".repeat(64),
		version: "v".repeat(32),
		ab: Object.fromEntries(
			Array.from({ length: MAX_EXPERIMENTS }, (_, i) => [String(i).padStart(64, "e"), "v".repeat(64)]),
		),
		events: Array.from({ length: MAX_EVENTS }, () => event),
	});
	accepted(body);
	const bytes = Buffer.byteLength(
		JSON.stringify({ ...body, events: body.events.map((e) => ({ ...e, detail: "\ud800".repeat(4000) })) }),
	);
	// Lone surrogates reserve the maximum six-byte JSON escape per character in fields, message and future detail.
	assert.equal(Buffer.byteLength(JSON.stringify("\ud800")) - 2, 6);
	assert.ok(bytes <= MAX_BODY_BYTES, `${bytes} bytes must fit within ${MAX_BODY_BYTES}`);
});

test("detail is only accepted as text on errors and cleaned without losing stack lines", () => {
	assert.equal(problem({ type: "design", name: "x", detail: "stack" }), "detail is only for errors");
	for (const detail of [null, 1, {}, []])
		assert.equal(refusal(batch({}, { type: "error", name: "x", status: undefined, detail })), "bad detail");
	const row = accepted(
		batch(
			{},
			{
				type: "error",
				name: "x",
				status: undefined,
				detail: ` a\r\nb\rc\u2028d\u2029\t\n\u0000\u0001\u007f\u0085${"x".repeat(4100)}`,
			},
		),
	).rows[0];
	assert.equal(Reflect.get(row, "detail"), ` a\nb\nc\nd\n\t\n    ${"x".repeat(4100)}`.slice(0, 4000));
	assert.equal(Reflect.get(accepted(batch()).rows[0], "detail"), null);
});

test("error messages and detail redact URL secrets and home directories; empty detail is null", () => {
	const text = "failed https://game.test/a?token=private#secret at /home/alice/game.ts";
	const row = accepted(batch({}, { type: "error", name: text, status: "error", detail: text })).rows[0];
	assert.equal(row.name, "failed https://game.test/a at ~/game.ts");
	assert.equal(row.detail, row.name);
	assert.equal(accepted(batch({}, { type: "error", name: "boom", status: "error", detail: "" })).rows[0].detail, null);
});

test("where a player came from is kept when it is a name, and ignored when it isn't", () => {
	assert.equal(accepted(batch({ source: "itch.io" })).source, "itch.io");
	assert.equal(accepted(batch({})).source, null);
	for (const source of [7, "", "two words", "x".repeat(65), { a: 1 }, null])
		assert.equal(accepted(batch({ source })).source, null, JSON.stringify(source));
});

test("a bad sdk value is ignored, not refused", () => {
	assert.equal(accepted(batch({ sdk: "ts/1.0.0" })).sdk, "ts/1.0.0");
	assert.equal(accepted(batch({})).sdk, null);
	for (const sdk of ["", "ts", "ruby/1.0", "ts/", `ts/${"1".repeat(21)}`, "ts/1 0", 7, null, {}, ["ts/1.0.0"]])
		assert.equal(accepted(batch({ sdk })).sdk, null, JSON.stringify(sdk));
	assert.match("godot/1.2.3-rc.1+b5", SDK_ID);
});

test("a refusal says which event was refused, and tells an old time from one too far ahead", () => {
	const refused = (e: Record<string, unknown>, at = now) => {
		const r = validate(batch({ events: [{ type: "design", name: "ok", ts: now }, e] }), at);
		if (!("error" in r)) assert.fail("expected a refusal");
		return r;
	};
	const bad = refused({ type: "design", name: "bad name", ts: now });
	assert.deepEqual([bad.error, bad.reason, bad.key, bad.index], ["bad name", "bad name", "pk_a", 1]);
	assert.deepEqual(bad.event, { type: "design", name: "bad name", ts: now });
	const old = refused({ type: "design", name: "x", ts: now - 31 * 86400000 });
	assert.deepEqual([old.error, old.reason], ["bad ts", "old timestamp"]);
	const ahead = refused({ type: "design", name: "x", ts: now + 2 * 3600000 });
	assert.deepEqual([ahead.error, ahead.reason], ["bad ts", "too far in the future"]);
	const header = validate(batch({ install: "x" }));
	assert.ok("error" in header && header.index === null && header.key === "pk_a", "a fault in the batch has no event");
	const nokey = validate(batch({ key: 5 }));
	assert.ok("error" in nokey && nokey.key === null, "no key to count it against");
});

test("every reason a refusal with a known key is counted under is in REFUSAL_REASONS, and the list has no key reason", () => {
	const bodies = [
		batch({ install: "x" }),
		batch({ session: "x" }),
		batch({ platform: "xbox" }),
		batch({ runtime: "native" }),
		batch({ version: "" }),
		batch({ events: [] }),
		batch({ events: Array(MAX_EVENTS + 1).fill(batch().events[0]) }),
		batch({ ab: 5 }),
		batch({ ab: Object.fromEntries(Array.from({ length: MAX_EXPERIMENTS + 1 }, (_, i) => [`e${i}`, "a"])) }),
		batch({ events: [5] }),
		batch({}, { ts: "yesterday" }),
		batch({}, { ts: now - 31 * 86400000 }),
		batch({}, { ts: now + 2 * 3600000 }),
		batch({}, { type: "purchase" }),
		batch({}, { name: "has spaces" }),
		batch({}, { item: "no spaces" }),
		batch({}, { fields: { "bad key": 1 } }),
	];
	const seen = new Set<string>();
	for (const b of bodies) {
		const r = validate(b, now);
		if (!("error" in r)) assert.fail(`accepted: ${JSON.stringify(b)}`);
		assert.ok(REFUSAL_REASONS.includes(r.reason), `"${r.reason}" is not in REFUSAL_REASONS`);
		seen.add(r.reason);
	}
	assert.ok(seen.has("bad ts") && seen.has("old timestamp") && seen.has("too far in the future"));
	assert.ok(seen.has(`events must be 1-${MAX_EVENTS} items`) && seen.has(`ab: at most ${MAX_EXPERIMENTS} experiments`));
	assert.ok(!REFUSAL_REASONS.includes("bad key"), "a refusal with no known key is counted for nobody");
	assert.equal(new Set(REFUSAL_REASONS).size, REFUSAL_REASONS.length);
});

test("NAME_MAX is the length NAME allows", () => {
	assert.ok(NAME.test("a".repeat(NAME_MAX)));
	assert.ok(!NAME.test("a".repeat(NAME_MAX + 1)));
});
