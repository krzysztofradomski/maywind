// Segments (src/segments.ts): checking a definition, compiling it to named values only, and the engine narrowing every
// metric to the installs it matches.

import assert from "node:assert/strict";
import { test } from "node:test";
import { METRICS } from "../../src/catalogue.ts";
import { addDays, type Ctx, runMetric, type SeriesResult } from "../../src/metrics.ts";
import {
	checkSegment,
	compileSegment,
	matcherSql,
	type Rule,
	type SegmentDef,
	SegmentError,
} from "../../src/segments.ts";
import { api, batch, type Created, env, now, post, today, useWorker } from "../worker.ts";

useWorker({ seed: true, demo: true });

const DAY = 86400000;
const period = { from: addDays(today, -29), to: today };
const ctx = (id: string, segment: SegmentDef | null, f = period): Ctx => ({ db: env.DB, id, f, segment });
const game = async (name: string) => (await api<Created>("/games", { method: "POST", body: { name } })).body;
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
});

test("a segment matching nobody gives zeros with the normal shape", async () => {
	const empty = await game("Empty");
	const nobody: SegmentDef = { match: "all", rules: [{ kind: "attr", attr: "country", op: "is", values: ["ZZ"] }] };
	for (const m of METRICS) {
		const event = m.event === "custom" ? "shop:*" : null;
		const segmented = await runMetric({ ...ctx("demo", nobody), event }, m.id);
		const blank = await runMetric({ ...ctx(empty.id, null), event }, m.id);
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
