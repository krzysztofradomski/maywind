// Segments (src/segments.ts): checking a definition, compiling it to named values only, and the engine narrowing every
// metric to the installs it matches.

import assert from "node:assert/strict";
import { test } from "node:test";
import { METRICS, type MetricDef } from "../../src/catalogue.ts";
import { append, type EventRow } from "../../src/db.ts";
import { addDays, type Ctx, runMetric, type SeriesResult } from "../../src/metrics.ts";
import {
	checkFunnel,
	checkMatcher,
	checkSegment,
	compileSegment,
	DEFAULT_LOOKBACK_DAYS,
	type FunnelDef,
	FunnelError,
	MAX_SEGMENT_VALUES,
	type Matcher,
	matcherSql,
	type Rule,
	type SegmentDef,
	SegmentError,
	withSegmentValues,
} from "../../src/segments.ts";
import { api, batch, type Created, env, now, post, today, useWorker } from "../worker.ts";

useWorker({ seed: true, demo: true });

const DAY = 86400000;
const period = { from: addDays(today, -29), to: today };
const ctx = (id: string, segment: SegmentDef | null, f = period): Ctx => ({ db: env.DB, id, f, segment });
const game = async (name: string) => (await api<Created>("/games", { method: "POST", body: { name } })).body;
// What a metric needs beyond the period to run: a custom event's name, or a funnel.
const SHOP: FunnelDef = { steps: [{ type: "design", name: "shop:open" }, { type: "business" }], window_hours: 24 };
const START: Matcher = { type: "design", name: "shop:open" };
const needs = (m: MetricDef) => ({
	event: m.event === "custom" ? "shop:*" : null,
	funnel: m.needs === "funnel" ? SHOP : null,
	field: "score", // read by field_value_dist and by dim=field, ignored by the rest
	retention: m.needs === "retention" ? { start: START, back: { type: "session_start" } satisfies Matcher } : null,
});
const lastDau = async (id: string, segment: SegmentDef | null, f = period) =>
	((await runMetric(ctx(id, segment, f), "dau")) as SeriesResult).series[0]?.values.at(-1) ?? 0;
const dauTotal = async (id: string, segment: SegmentDef | null, f = period) =>
	((await runMetric(ctx(id, segment, f), "dau")) as SeriesResult).series.reduce(
		(n, s) => n + s.values.reduce<number>((m, v) => m + (v ?? 0), 0),
		0,
	);

test("checkSegment refuses unknown kinds, more than 10 rules and bad names", () => {
	assert.throws(() => checkSegment({ match: "all", rules: [{ kind: "sql", q: "1" }] }), SegmentError);
	assert.throws(() => checkSegment({ match: "all", rules: Array(11).fill({ kind: "first_seen" }) }), /at most 10/);
	const refused: [unknown, RegExp][] = [
		[null, /object/],
		[{ match: "some", rules: [] }, /"all" or "any"/],
		[{ match: "all", rules: [] }, /at least one rule/],
		[{ match: "all", rules: "x" }, /list/],
		[{ match: "all", rules: [null] }, /Rule 1/],
		[{ match: "all", rules: [{ kind: "attr", attr: "ip", op: "is", values: ["x"] }] }, /platform, runtime/],
		[{ match: "all", rules: [{ kind: "attr", attr: "platform", op: "like", values: ["x"] }] }, /"is" or "is_not"/],
		[{ match: "all", rules: [{ kind: "attr", attr: "platform", op: "is", values: [] }] }, /1 to 20/],
		[{ match: "all", rules: [{ kind: "attr", attr: "platform", op: "is", values: Array(21).fill("ios") }] }, /1 to 20/],
		[{ match: "all", rules: [{ kind: "attr", attr: "platform", op: "is", values: [3] }] }, /text/],
		[{ match: "all", rules: [{ kind: "first_seen" }] }, /within_days, from or to/],
		[{ match: "all", rules: [{ kind: "first_seen", within_days: 0 }] }, /within_days/],
		[{ match: "all", rules: [{ kind: "first_seen", within_days: 1.5 }] }, /within_days/],
		[{ match: "all", rules: [{ kind: "first_seen", from: "2026-13-01" }] }, /YYYY-MM-DD/],
		[{ match: "all", rules: [{ kind: "first_seen", from: "2026-02-01", to: "2026-01-01" }] }, /from .* after to/],
		[{ match: "all", rules: [{ kind: "did", event: { type: "click" } }] }, /type/],
		[{ match: "all", rules: [{ kind: "did", event: "progress" }] }, /event/],
		[{ match: "all", rules: [{ kind: "did", event: { type: "design", name: "a b" } }] }, /name/],
		[{ match: "all", rules: [{ kind: "did", event: { type: "design", name: "*" } }] }, /leave name out/],
		[{ match: "all", rules: [{ kind: "did", event: { type: "error", name: "" } }] }, /name/],
		[{ match: "all", rules: [{ kind: "did", event: { type: "progress", status: "won" } }] }, /start, complete, fail/],
		[{ match: "all", rules: [{ kind: "did", event: { type: "design", status: "x" } }] }, /takes no status/],
		[{ match: "all", rules: [{ kind: "did", event: { type: "design" }, min: 0 }] }, /min/],
		[{ match: "all", rules: [{ kind: "did", event: { type: "design" }, min: 3, max: 2 }] }, /max/],
		[{ match: "all", rules: [{ kind: "did_not", event: { type: "design" }, within_days: 9999 }] }, /within_days/],
		[{ match: "all", rules: [{ kind: "spent", op: ">", amount: 1 }] }, /">=" or "<"/],
		[{ match: "all", rules: [{ kind: "spent", op: ">=", amount: Number.NaN }] }, /amount/],
		[{ match: "all", rules: [{ kind: "spent", op: ">=", amount: 1, currency: "usd" }] }, /ISO 4217/],
		[{ match: "all", rules: [{ kind: "played", op: ">", seconds: 10 }] }, /">=" or "<"/],
		[{ match: "all", rules: [{ kind: "played", op: ">=", seconds: 0 }] }, /seconds/],
		[{ match: "all", rules: [{ kind: "played", op: ">=", seconds: "10" }] }, /seconds/],
		[{ match: "all", rules: [{ kind: "field", event: { type: "design" }, field: 'a"b', op: "=", value: 1 }] }, /field/],
		[{ match: "all", rules: [{ kind: "field", event: { type: "design" }, field: "a", op: "~", value: 1 }] }, /op/],
		[
			{ match: "all", rules: [{ kind: "field", event: { type: "design" }, field: "a", op: ">", value: "x" }] },
			/number/,
		],
		[{ match: "all", rules: [{ kind: "field", event: { type: "design" }, field: "a", op: "=", value: [] }] }, /value/],
	];
	for (const [def, why] of refused) assert.throws(() => checkSegment(def), why, JSON.stringify(def));
	const ok: SegmentDef = {
		match: "any",
		rules: [
			{ kind: "attr", attr: "country", op: "is_not", values: ["US"] },
			{ kind: "first_seen", from: "2026-01-01", to: "2026-02-01" },
			{ kind: "did", event: { type: "progress", name: "level-*", status: "complete" }, min: 2, max: 5, within_days: 7 },
			{ kind: "did_not", event: { type: "error", name: "Boss crashed: 50% of the time" } },
			{ kind: "spent", op: "<", amount: 5, currency: "EUR" },
			{ kind: "played", op: ">=", seconds: 10 },
			{ kind: "field", event: { type: "design", name: "shop:open" }, field: "tab", op: "!=", value: "gems" },
		],
	};
	assert.deepEqual(checkSegment(JSON.parse(JSON.stringify(ok))), ok);
});

test("compiled SQL contains no value text", () => {
	const { sql } = compileSegment({
		match: "all",
		rules: [{ kind: "did", event: { type: "design", name: "x'); DROP" } }],
	});
	assert.ok(!sql.includes("DROP"));
	const all = compileSegment({
		match: "all",
		rules: [
			{ kind: "attr", attr: "platform", op: "is", values: ["SECRETA", "SECRETB"] },
			{ kind: "first_seen", from: "2026-01-01" },
			{ kind: "did", event: { type: "progress", name: "SECRETC*", status: "complete" }, within_days: 3 },
			{ kind: "spent", op: ">=", amount: 12.5, currency: "SEK" },
			{ kind: "field", event: { type: "design" }, field: "SECRETD", op: ">", value: 41 },
		],
	});
	for (const text of ["SECRET", "2026-01-01", "complete", "12.5", "SEK", "41"])
		assert.ok(!all.sql.includes(text), text);
	assert.match(all.sql, /^SELECT install_id FROM inst WHERE /);
	assert.ok(Object.keys(all.values).every((k) => /^sg\d+$/.test(k)));
	assert.ok(Object.values(all.values).includes('$."SECRETD"'), "the field path is a value");
	const values: Record<string, unknown> = { sg0: "taken" };
	const m = matcherSql({ type: "design", name: "a*" }, "sg", values, "e");
	assert.ok(m.includes("e.name") && !m.includes("LIKE") && !m.includes("'"), m);
	assert.deepEqual(values, { sg0: "taken", sg1: "design", sg2: "a" });
});

test("a rule picks players by where they came from", async () => {
	const { id, key } = await game("Sources");
	for (const [install, source] of [
		["install-it01", "itch.io"],
		["install-it02", "itch.io"],
		["install-di01", "direct"],
		["install-na01", undefined],
	])
		await post(batch({ key, install, session: `session-${install}`, source }));
	const from = (op: "is" | "is_not", ...values: string[]): SegmentDef =>
		checkSegment({ match: "all", rules: [{ kind: "attr", attr: "source", op, values }] });
	assert.equal(await lastDau(id, from("is", "itch.io")), 2);
	assert.equal(await lastDau(id, from("is_not", "itch.io")), 2);
	assert.equal(await lastDau(id, from("is", "unknown")), 1, "as in breakdowns");
});

test("payers on windows: dau narrowed to them", async () => {
	const { id, key } = await game("Payers");
	const play = (install: string, platform: string, pay: boolean) =>
		post(
			batch({
				key,
				install,
				session: `session-${install}`,
				platform,
				events: [
					{ type: "session_start", ts: now },
					...(pay ? [{ type: "business", name: "gems", value: 4.99, currency: "USD", ts: now }] : []),
				],
			}),
		);
	await play("install-p1", "windows", true);
	await play("install-p2", "windows", false);
	await play("install-p3", "ios", true);
	const payersOnWindows: SegmentDef = {
		match: "all",
		rules: [
			{ kind: "attr", attr: "platform", op: "is", values: ["windows"] },
			{ kind: "spent", op: ">=", amount: 1 },
		],
	};
	assert.equal(await lastDau(id, null), 3);
	assert.equal(await lastDau(id, payersOnWindows), 1);
	assert.equal(await lastDau(id, { ...payersOnWindows, match: "any" }), 3);
	const nonPayers: SegmentDef = { match: "all", rules: [{ kind: "spent", op: "<", amount: 1 }] };
	assert.equal(await lastDau(id, nonPayers), 1, "an install that never paid has spent 0");
	assert.equal(await lastDau(id, { match: "all", rules: [{ kind: "spent", op: ">=", amount: 0 }] }), 3);
	assert.equal(
		await lastDau(id, { match: "all", rules: [{ kind: "spent", op: ">=", amount: 1, currency: "EUR" }] }),
		0,
	);
	assert.equal(
		await lastDau(id, { match: "all", rules: [{ kind: "attr", attr: "platform", op: "is_not", values: ["windows"] }] }),
		1,
	);
	assert.equal(
		await lastDau(id, { match: "all", rules: [{ kind: "did_not", event: { type: "business" } }] }),
		1,
		"did_not keeps the install that never bought",
	);
	assert.equal(
		await lastDau(id, { match: "all", rules: [{ kind: "attr", attr: "country", op: "is", values: ["unknown"] }] }),
		3,
		"a country the edge did not give is 'unknown', as in breakdowns",
	);
	// The other rule kinds on the same game: everyone started today.
	assert.equal(await lastDau(id, { match: "all", rules: [{ kind: "first_seen", within_days: 1 }] }), 3);
	assert.equal(await lastDau(id, { match: "all", rules: [{ kind: "first_seen", to: addDays(today, -1) }] }), 0);
	assert.equal(await lastDau(id, { match: "all", rules: [{ kind: "first_seen", from: today, to: today }] }), 3);
});

test("did counts events, and names match exactly or by a literal prefix", async () => {
	const { id, key } = await game("Did");
	const send = (install: string, events: Record<string, unknown>[]) =>
		post(batch({ key, install, session: `session-${install}`, events: events.map((e) => ({ ts: now, ...e })) }));
	await send("install-d1", [
		{ type: "error", name: "a_b%c", status: "error" },
		{ type: "design", name: "shop:open", fields: { tab: "gems", spend: 50 } },
		{ type: "design", name: "shop:open", fields: { tab: "coins", spend: 5 } },
	]);
	await send("install-d2", [
		{ type: "error", name: "axbyc", status: "error" },
		{ type: "design", name: "shop:open", fields: { tab: "coins", spend: 20 } },
	]);
	await send("install-d3", [{ type: "design", name: "shopping" }]);
	const did = (event: Rule & { kind: "did" }) => lastDau(id, { match: "all", rules: [event] });
	assert.equal(await did({ kind: "did", event: { type: "error", name: "a_b%*" } }), 1, "% and _ are literal");
	assert.equal(await did({ kind: "did", event: { type: "error", name: "a_b%c", status: "error" } }), 1);
	assert.equal(await did({ kind: "did", event: { type: "error", status: "critical" } }), 0);
	assert.equal(await did({ kind: "did", event: { type: "design", name: "shop:*" } }), 2);
	assert.equal(await did({ kind: "did", event: { type: "design", name: "shop*" } }), 3);
	assert.equal(await did({ kind: "did", event: { type: "design", name: "shop:open" }, min: 2 }), 1);
	assert.equal(await did({ kind: "did", event: { type: "design", name: "shop:open" }, max: 1 }), 1);
	const field = (op: "=" | "!=" | ">" | "<", value: string | number, f = "tab") =>
		lastDau(id, {
			match: "all",
			rules: [{ kind: "field", event: { type: "design", name: "shop:open" }, field: f, op, value }],
		});
	assert.equal(await field("=", "gems"), 1);
	assert.equal(await field("!=", "gems"), 2, "any matching event with another value counts");
	assert.equal(await field(">", 10, "spend"), 2);
	assert.equal(await field("<", 10, "spend"), 1);
	// > and < compare numbers only: a text field is never "more than 10" (in SQLite any text is greater than any number).
	await send("install-d4", [{ type: "design", name: "shop:open", fields: { spend: "lots", code: 50 } }]);
	assert.equal(await field(">", 10, "spend"), 2, "text is not a number");
	assert.equal(await field("<", 1000, "spend"), 2, "text is not a number");
	// = and != are strict: the text "50" is not the number 50.
	assert.equal(await field("=", 50, "code"), 1);
	assert.equal(await field("=", "50", "code"), 0);
});

test("a segment matching nobody gives zeros with the normal shape", async () => {
	const empty = await game("Empty");
	const nobody: SegmentDef = { match: "all", rules: [{ kind: "attr", attr: "country", op: "is", values: ["ZZ"] }] };
	for (const m of METRICS) {
		const segmented = await runMetric({ ...ctx("demo", nobody), ...needs(m) }, m.id);
		const blank = await runMetric({ ...ctx(empty.id, null), ...needs(m) }, m.id);
		assert.deepEqual(segmented, blank, `${m.id}: a segment matching nobody reads like a game with no data`);
	}
});

test("within_days follows the period's last day", async () => {
	const { id, key } = await game("Window");
	const tenDaysAgo = now - 10 * DAY;
	await post(
		batch({
			key,
			install: "install-w1",
			session: "session-w1",
			events: [
				{ type: "session_start", ts: tenDaysAgo },
				{ type: "design", name: "tutorial:done", ts: tenDaysAgo },
			],
		}),
	);
	const thatDay = addDays(today, -10);
	const then = { from: addDays(thatDay, -29), to: thatDay };
	const recent = (rule: Rule): SegmentDef => ({ match: "all", rules: [rule] });
	const did = recent({ kind: "did", event: { type: "design", name: "tutorial:done" }, within_days: 3 });
	const fresh = recent({ kind: "first_seen", within_days: 3 });
	const quiet = recent({ kind: "did_not", event: { type: "design" }, within_days: 3 });
	assert.equal(await dauTotal(id, null), 1);
	assert.equal(await dauTotal(id, did), 0, "ten days ago is outside the 3 days before today");
	assert.equal(await dauTotal(id, did, then), 1, "a period ending that day keeps it");
	assert.equal(await dauTotal(id, fresh), 0);
	assert.equal(await dauTotal(id, fresh, then), 1);
	assert.equal(await dauTotal(id, quiet), 1, "nothing in the 3 days before today");
	assert.equal(await dauTotal(id, quiet, then), 0);
});

test(`a rule without within_days looks back ${DEFAULT_LOOKBACK_DAYS} days before the period's last day, no further`, async () => {
	const { id } = await game("Lookback");
	const old = now - 400 * DAY;
	const row = (type: string, ts: number, more: Partial<EventRow> = {}): EventRow => ({
		install_id: "install-lb",
		session_id: `session-lb-${ts}`,
		platform: "windows",
		runtime: "browser",
		version: "1.0.0",
		type,
		name: null,
		status: null,
		value: null,
		item: null,
		currency: null,
		fields: null,
		detail: null,
		fp: null,
		country: null,
		ts,
		day: new Date(ts).toISOString().slice(0, 10),
		...more,
	});
	// 400 days ago the install bought, reached a stage and sent a field; today it only launched.
	await append(env.DB, id, [
		row("session_start", old),
		row("business", old, { name: "pack", value: 10, currency: "USD" }),
		row("design", old, { name: "old:thing", fields: JSON.stringify({ score: 5 }) }),
		row("session_start", now),
	]);
	const oldDay = addDays(today, -400);
	const then = { from: addDays(oldDay, -29), to: oldDay };
	const one = (rule: Rule): SegmentDef => ({ match: "all", rules: [rule] });
	const thing: Matcher = { type: "design", name: "old:thing" };
	const rules: [string, SegmentDef, number][] = [
		["did", one({ kind: "did", event: thing }), 0],
		["did, at least once", one({ kind: "did", event: thing, min: 1 }), 0],
		["did not", one({ kind: "did_not", event: thing }), 1],
		["spent", one({ kind: "spent", op: ">=", amount: 10 }), 0],
		["field", one({ kind: "field", event: thing, field: "score", op: "=", value: 5 }), 0],
	];
	for (const [why, def, today_] of rules) {
		assert.equal(await dauTotal(id, def), today_, `${why}: 400 days before today is past the lookback`);
		assert.equal(await dauTotal(id, def, then), 1 - today_, `${why}: a period ending that day reads it`);
	}
});

test("spent, played and counted did rules read their event type's index, not every event the game sent", async () => {
	const seen: { sql: string; args: unknown[] }[] = [];
	// Only prepare(...).bind(...).all() is used by projectQuery, so the fake records those and passes them on.
	const db = {
		prepare: (sql: string) => ({
			bind: (...args: unknown[]) => {
				seen.push({ sql, args });
				return env.DB.prepare(sql).bind(...args);
			},
		}),
	} as unknown as D1Database;
	for (const rule of [
		{ kind: "spent", op: ">=", amount: 1 },
		{ kind: "played", op: ">=", seconds: 10 },
		{ kind: "did", event: { type: "progress" }, min: 2 },
		{ kind: "did", event: { type: "design", name: "shop:*" }, max: 3, within_days: 7 },
	] satisfies Rule[]) {
		seen.length = 0;
		await runMetric({ db, id: "demo", f: period, segment: { match: "all", rules: [rule] } }, "dau");
		assert.ok(seen.length > 0);
		for (const { sql, args } of seen) {
			const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
				.bind(...args)
				.all<{ detail: string }>();
			const lines = plan.results.map((r) => r.detail);
			assert.ok(!lines.some((l) => /events_by_install/.test(l)), `${rule.kind}: ${lines.join("\n")}`);
		}
	}
});

test("played adds up an install's sessions, from the start of each to its end or last error", async () => {
	const { id, key } = await game("Played");
	// One session: its events, each at a second after its start.
	const session = (install: string, n: number, events: [type: string, at: number][], day = now) =>
		post(
			batch({
				key,
				install,
				session: `session-${install}-${n}`,
				events: events.map(([type, at], i) => ({
					type,
					...(type === "error" || type === "design" ? { name: "x" } : {}),
					n: i,
					ts: day - 3_600_000 * n + at * 1000,
				})),
			}),
		);
	// A bot: gone at once. Someone who came twice for 6 seconds. A crash at 30 seconds, whose end never arrived.
	await session("install-bot1", 1, [
		["session_start", 0],
		["error", 0.1],
		["session_end", 0.2],
	]);
	for (const n of [1, 2])
		await session("install-two6", n, [
			["session_start", 0],
			["design", 3],
			["session_end", 6],
		]);
	await session("install-boom", 1, [
		["session_start", 0],
		["error", 30],
	]);
	const played = (op: ">=" | "<", seconds: number): SegmentDef => ({
		match: "all",
		rules: [{ kind: "played", op, seconds }],
	});
	assert.equal(await lastDau(id, null), 3);
	assert.equal(await lastDau(id, played(">=", 10)), 2, "the bot is left out");
	assert.equal(await lastDau(id, played("<", 10)), 1, "and can be looked at alone");
	assert.equal(await lastDau(id, played(">=", 12)), 2, "two sessions of 6 seconds make 12");
	assert.equal(await lastDau(id, played(">=", 12.5)), 1);
	assert.equal(await lastDau(id, played(">=", 31)), 0);
	// An install whose sessions are all past the lookback has played for no time.
	const before = { from: addDays(today, -500), to: addDays(today, -400) };
	assert.equal(await dauTotal(id, played(">=", 10), before), 0);
});

test("a segmented run and an unsegmented one never share a memo entry", async () => {
	const memo = new Map<string, Promise<unknown[]>>();
	const run = async (segment: SegmentDef | null) =>
		((await runMetric({ ...ctx("A", segment), memo }, "events_total")) as SeriesResult).total;
	const plain = await run(null);
	assert.ok(plain && plain > 0);
	const windows = (op: "is" | "is_not"): SegmentDef => ({
		match: "all",
		rules: [{ kind: "attr", attr: "platform", op, values: ["windows"] }],
	});
	assert.equal(await run(windows("is")), plain, "game A's seeded install plays on windows");
	// The same values under another operator are a different segment, not a memo hit.
	assert.equal(await run(windows("is_not")), 0);
	assert.equal(await run(null), plain);
});

test("SegmentError messages say which rule is wrong and how to fix it", () => {
	assert.throws(
		() => checkSegment({ match: "all", rules: [{ kind: "spent", op: ">=", amount: "5" }] }),
		(e: unknown) => e instanceof SegmentError && e.message.startsWith("Rule 1: amount must be a number"),
	);
});

// The most values a segment can bind: 6 did rules with every option (6 values each) and 2 spent rules with a currency.
const largest = (): SegmentDef => {
	const rules: Rule[] = [];
	for (let i = 0; i < 6; i++)
		rules.push({
			kind: "did",
			event: { type: "progress", name: `level-${i}*`, status: "complete" },
			min: 1,
			max: 99,
			within_days: 30,
		});
	rules.push(
		{ kind: "spent", op: ">=", amount: 0, currency: "USD" },
		{ kind: "spent", op: "<", amount: 1e9, currency: "EUR" },
	);
	return { match: "any", rules };
};

test("each attr rule binds one value, however long its list", () => {
	const values = Array.from({ length: 20 }, (_, i) => `v${i}`);
	const def: SegmentDef = {
		match: "all",
		rules: Array.from({ length: 10 }, () => ({ kind: "attr", attr: "version", op: "is", values }) as const),
	};
	assert.equal(Object.keys(compileSegment(checkSegment(def)).values).length, 10);
	assert.match(compileSegment(def).sql, /json_each/);
});

test("the largest segment checkSegment accepts runs on every metric with every breakdown", async () => {
	const def = checkSegment(largest());
	assert.equal(Object.keys(compileSegment(def).values).length, MAX_SEGMENT_VALUES);
	for (const m of METRICS)
		for (const dim of [null, ...(m.dims ?? [])]) await runMetric({ ...ctx("demo", def), dim, ...needs(m) }, m.id);
	const over = { ...def, rules: [...def.rules, { kind: "first_seen", from: "2026-01-01" }] };
	assert.throws(
		() => checkSegment(over),
		(e: unknown) => e instanceof SegmentError && /at most 40 values.*drop/.test(e.message),
	);
});

test("a segment is computed once per query, however often the query reads it", async () => {
	const seen: { sql: string; args: unknown[] }[] = [];
	// Only prepare(...).bind(...).all() is used by projectQuery, so the fake records those and passes them on.
	const db = {
		prepare: (sql: string) => ({
			bind: (...args: unknown[]) => {
				seen.push({ sql, args });
				return env.DB.prepare(sql).bind(...args);
			},
		}),
	} as unknown as D1Database;
	const def: SegmentDef = { match: "all", rules: [{ kind: "spent", op: ">=", amount: 1 }] };
	await runMetric({ db, id: "demo", f: period, segment: def }, "conversion");
	assert.ok(seen.length > 0);
	for (const { sql, args } of seen) {
		const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.bind(...args)
			.all<{ detail: string }>();
		const lines = plan.results.map((r) => r.detail);
		assert.equal(lines.filter((l) => /MATERIALIZE seg\b/.test(l)).length, 1, lines.join("\n"));
	}
});

test("segment values never replace a query's own values", () => {
	assert.deepEqual(withSegmentValues({ from: "a", cur: "USD" }, { sg0: 1 }), { from: "a", cur: "USD", sg0: 1 });
	assert.throws(() => withSegmentValues({ sg0: "mine" }, { sg0: 1 }), /sg0/);
});

// --- funnels

test("checkFunnel takes 2 to 10 steps and a window of 1 to 720 hours, and says how to fix anything else", () => {
	const step = { type: "design", name: "shop:open" };
	const refused: [unknown, RegExp][] = [
		[null, /A funnel is an object/],
		[{ steps: "x", window_hours: 24 }, /steps must be a list/],
		[{ steps: [step], window_hours: 24 }, /2 to 10 steps; this one has 1/],
		[{ steps: Array(11).fill(step), window_hours: 24 }, /2 to 10 steps; this one has 11/],
		[{ steps: [step, step] }, /window_hours must be a whole number of hours from 1 to 720/],
		[{ steps: [step, step], window_hours: 0 }, /window_hours/],
		[{ steps: [step, step], window_hours: 721 }, /window_hours/],
		[{ steps: [step, step], window_hours: 1.5 }, /window_hours/],
		[{ steps: [step, { type: "click" }], window_hours: 24 }, /Step 2: event type must be one of/],
		[{ steps: [step, "shop:buy"], window_hours: 24 }, /Step 2: event must be an object/],
		[{ steps: [{ type: "design", name: "a b" }, step], window_hours: 24 }, /Step 1: event name/],
		[{ steps: [step, { type: "design", status: "x" }], window_hours: 24 }, /Step 2: a design event takes no status/],
	];
	for (const [def, why] of refused) {
		assert.throws(() => checkFunnel(def), why, JSON.stringify(def));
		assert.throws(() => checkFunnel(def), FunnelError);
		assert.throws(() => checkFunnel(def), SegmentError, "the API answers 400 for both");
	}
	const ok = checkFunnel({
		steps: [
			{ type: "progress", name: "level-*", status: "complete", extra: "dropped" },
			{ type: "error", name: "50%_off" },
		],
		window_hours: 720,
		note: "dropped too",
	});
	assert.deepEqual(ok, {
		steps: [
			{ type: "progress", name: "level-*", status: "complete" },
			{ type: "error", name: "50%_off" },
		],
		window_hours: 720,
	});
});

test("the largest funnel with the largest segment runs on every breakdown, within D1's 100 values", async () => {
	// R3-14: ten steps, each with a prefix name and a status (three values each), under a 40-value segment.
	const funnel = checkFunnel({
		steps: Array.from({ length: 10 }, (_, i) => ({ type: "progress", name: `level-${i}*`, status: "complete" })),
		window_hours: 720,
	});
	const segment = checkSegment(largest());
	const bound: number[] = [];
	// Only prepare(...).bind(...).all() is used by projectQuery, so the fake counts the values and passes them on.
	const db = {
		prepare: (sql: string) => ({
			bind: (...args: unknown[]) => {
				bound.push(args.length);
				return env.DB.prepare(sql).bind(...args);
			},
		}),
	} as unknown as D1Database;
	const custom = METRICS.find((m) => m.needs === "funnel");
	assert.ok(custom);
	for (const dim of [null, ...(custom.dims ?? [])])
		await runMetric({ db, id: "demo", f: period, segment, funnel, dim }, custom.id);
	assert.ok(bound.length > 0);
	assert.ok(Math.max(...bound) <= 100, `at most ${Math.max(...bound)} values bound`);
});

test("checkMatcher reads session_start (no name, no status) and is what retention checks its events with", () => {
	assert.deepEqual(checkMatcher({ type: "session_start", junk: 1 }), { type: "session_start" });
	assert.throws(() => checkMatcher({ type: "session_start", name: "x" }), /takes no name/);
	assert.throws(() => checkMatcher({ type: "session_start", status: "start" }), /takes no status/);
	const rule = { kind: "did", event: { type: "session_start" }, min: 3 };
	assert.deepEqual(checkSegment({ match: "all", rules: [rule] }).rules, [rule]);
});
