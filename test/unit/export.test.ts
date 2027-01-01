// Raw events out (src/export.ts): pages over a range keyed by rid, installs by id, and the CSV and NDJSON files.

import assert from "node:assert/strict";
import { test } from "node:test";
import { append, type EventRow } from "../../src/db.ts";
import {
	type Cursor,
	eventPage,
	installPage,
	type RawEvent,
	type StoredEvent,
	toCsv,
	toNdjson,
} from "../../src/export.ts";
import { env, useWorker } from "../worker.ts";

useWorker();

let games = 0;
/** A game of its own, so no other test's events land in its pages. */
async function newGame(): Promise<string> {
	const id = `X${++games}`;
	await env.DB.prepare("INSERT INTO projects (id, name, created_at) VALUES (?, ?, 0)").bind(id, id).run();
	return id;
}

const row = (install: string, day: string, over: Partial<EventRow> = {}): EventRow => ({
	install_id: install,
	session_id: `s-${install}`,
	platform: "windows",
	runtime: "browser",
	version: "1.0.0",
	type: "design",
	name: "tap",
	status: null,
	value: null,
	item: null,
	currency: null,
	fields: null,
	detail: null,
	fp: null,
	country: null,
	ts: Date.parse(`${day}T12:00:00Z`),
	day,
	...over,
});

/** Every page of a range, as a caller loops: `between` runs after each page but the last. */
async function everyPage(
	game: string,
	o: { from: string; to: string; types?: string[]; limit: number },
	between: (page: number) => Promise<void> = async () => {},
) {
	const pages: { events: StoredEvent[]; next: Cursor | null }[] = [];
	let after: 0 | Cursor = 0;
	for (;;) {
		const page = await eventPage(env.DB, game, { ...o, after });
		pages.push(page);
		if (page.next === null) return pages;
		assert.ok(page.next.after > (after === 0 ? 0 : after.after), "the cursor only moves on");
		after = page.next;
		await between(pages.length);
	}
}

test("pages cover a range exactly once while events keep arriving, and end where the range ended when paging began", async () => {
	const game = await newGame();
	const days = ["2026-11-01", "2026-11-02", "2026-11-03"];
	// 25 events in the range, with another game's and out-of-range events between them.
	for (let i = 0; i < 25; i++) {
		await append(env.DB, game, [row(`i${i}`, days[i % 3])]);
		if (i % 4 === 0) await append(env.DB, "B", [row("b", days[0])]);
		if (i % 5 === 0) await append(env.DB, game, [row("outside", "2026-11-04")]);
	}
	// 5 more for the same days arrive between pages: late ones too (an offline device sending its first day). They come
	// after the range's last event when paging began, so they wait for the next download.
	let arrived = 0;
	const pages = await everyPage(game, { from: days[0], to: days[2], limit: 10 }, async (page) => {
		const now = page === 1 ? 2 : page === 2 ? 3 : 0;
		for (let i = 0; i < now; i++) {
			await append(env.DB, game, [row(`late${arrived}`, days[arrived % 3])]);
			arrived++;
		}
	});
	assert.equal(arrived, 5, "every late event was written while paging");
	const seen = pages.flatMap((p) => p.events);
	const rids = seen.map((e) => e.rid);
	assert.equal(seen.length, 25);
	assert.equal(new Set(rids).size, 25, "no event twice");
	assert.deepEqual(
		rids,
		[...rids].sort((a, b) => a - b),
		"ordered by rid",
	);
	assert.ok(
		seen.every((e) => days.includes(e.day) && e.install !== "b" && e.install !== "outside"),
		"only this game's range",
	);
	assert.equal(seen.filter((e) => e.install.startsWith("late")).length, 0);
	const again = (await everyPage(game, { from: days[0], to: days[2], limit: 100 })).flatMap((p) => p.events);
	assert.equal(again.filter((e) => e.install.startsWith("late")).length, 5, "the next download has them");
	assert.ok(
		pages.every((p) => p.events.length <= 10),
		"never more than the limit",
	);
});

test("a page reads at most limit of the game's events after the cursor, so a sparse range takes short pages", async () => {
	const game = await newGame();
	// History before the range is skipped on the first page, not paged through.
	for (let i = 0; i < 12; i++) await append(env.DB, game, [row(`old${i}`, "2026-10-01")]);
	await append(env.DB, game, [row("first", "2026-11-10")]);
	for (let i = 0; i < 12; i++) await append(env.DB, game, [row(`after${i}`, "2026-11-20")]);
	await append(env.DB, game, [row("last", "2026-11-10")]);
	const pages = await everyPage(game, { from: "2026-11-10", to: "2026-11-10", limit: 5 });
	assert.deepEqual(
		pages.map((p) => p.events.map((e) => e.install)),
		[["first"], [], ["last"]],
	);
	assert.equal(pages.at(-1)?.next, null);
	// A range with nothing in it is one empty last page.
	assert.deepEqual(await eventPage(env.DB, game, { from: "2026-01-01", to: "2026-01-31", after: 0, limit: 5 }), {
		events: [],
		next: null,
	});
});

test("paging a past range ends at the range's last event, not at the game's", async () => {
	const game = await newGame();
	for (let i = 0; i < 5; i++) await append(env.DB, game, [row(`in${i}`, "2026-09-01")]);
	// The game's history after the range: a page that reads on would page through all of it.
	for (let i = 0; i < 20; i++) await append(env.DB, game, [row(`later${i}`, "2026-09-02")]);
	const first = await eventPage(env.DB, game, { from: "2026-09-01", to: "2026-09-01", after: 0, limit: 5 });
	assert.deepEqual(
		first.events.map((e) => e.install),
		["in0", "in1", "in2", "in3", "in4"],
	);
	assert.equal(first.next, null, "the window reached the range's last rid");
	// A window that stops short of the range's last event carries its edge on, and still ends there.
	const pages = await everyPage(game, { from: "2026-09-01", to: "2026-09-01", limit: 2 });
	assert.deepEqual(
		pages.map((p) => p.events.length),
		[2, 2, 1],
	);
});

test("types narrow a page, and an event comes back with its fields as an object", async () => {
	const game = await newGame();
	const day = "2026-11-05";
	await append(env.DB, game, [
		row("a", day, { type: "progress", name: "level-1", status: "complete" }),
		row("a", day, {
			type: "business",
			name: "gems",
			value: 4.99,
			item: "shop",
			currency: "EUR",
			fields: '{"pack":"small","n":3}',
			country: "PL",
		}),
		row("a", day, { type: "error", name: "boom", detail: "at line 1" }),
	]);
	const { events, next } = await eventPage(env.DB, game, {
		from: day,
		to: day,
		types: ["business", "error"],
		after: 0,
		limit: 10,
	});
	assert.equal(next, null);
	assert.deepEqual(
		events.map((e) => e.type),
		["business", "error"],
	);
	const { rid, ...bought } = events[0];
	assert.ok(rid > 0);
	assert.deepEqual(bought, {
		install: "a",
		session: "s-a",
		platform: "windows",
		runtime: "browser",
		version: "1.0.0",
		country: "PL",
		type: "business",
		name: "gems",
		status: null,
		value: 4.99,
		item: "shop",
		currency: "EUR",
		fields: { pack: "small", n: 3 },
		detail: null,
		ts: Date.parse(`${day}T12:00:00Z`),
		day,
	});
	assert.equal(events[1].fields, null);
	assert.equal(events[1].detail, "at line 1");
});

test("installs page by install id, each once", async () => {
	const game = await newGame();
	const firstDay: Record<string, string> = { a: "2026-11-01", b: "2026-11-02", c: "2026-11-03", d: "2026-11-04" };
	await append(
		env.DB,
		game,
		["c", "a", "e", "b", "d"].map((i) => row(i, firstDay[i] ?? "2026-11-05", { country: "DE", source: "itch.io" })),
	);
	const first = await installPage(env.DB, game, { after: "", limit: 2 });
	assert.deepEqual(
		first.installs.map((i) => i.install),
		["a", "b"],
	);
	assert.equal(first.next, "b");
	assert.deepEqual(first.installs[0], {
		install: "a",
		first_day: "2026-11-01",
		platform: "windows",
		runtime: "browser",
		version: "1.0.0",
		country: "DE",
		source: "itch.io",
	});
	const second = await installPage(env.DB, game, { after: "b", limit: 2 });
	assert.deepEqual(
		second.installs.map((i) => i.install),
		["c", "d"],
	);
	const last = await installPage(env.DB, game, { after: "d", limit: 2 });
	assert.deepEqual(last, { installs: [{ ...first.installs[0], install: "e", first_day: "2026-11-05" }], next: null });
});

test("installs page by install id within one first-seen day, for the daily export", async () => {
	const game = await newGame();
	const firstDay: Record<string, string> = { a: "2026-11-01", b: "2026-11-02", c: "2026-11-02", d: "2026-11-02" };
	await append(
		env.DB,
		game,
		["d", "a", "c", "b"].map((i) => row(i, firstDay[i])),
	);
	const first = await installPage(env.DB, game, { after: "", limit: 2, day: "2026-11-02" });
	assert.deepEqual([first.installs.map((i) => i.install), first.next], [["b", "c"], "c"]);
	const last = await installPage(env.DB, game, { after: "c", limit: 2, day: "2026-11-02" });
	assert.deepEqual([last.installs.map((i) => [i.install, i.first_day]), last.next], [[["d", "2026-11-02"]], null]);
});

const ev = (over: Partial<RawEvent> = {}): RawEvent => ({
	install: "i1",
	session: "s1",
	platform: "ios",
	runtime: "app",
	version: "2.0",
	country: null,
	type: "design",
	name: "tap",
	status: null,
	value: null,
	item: null,
	currency: null,
	fields: null,
	detail: null,
	ts: 1764547200000,
	day: "2025-12-01",
	...over,
});

test("CSV neutralises formula cells", () => assert.match(toCsv([ev({ name: "=HYPERLINK(1)" })], false), /'=HYPERLINK/));

test("CSV prefixes every cell a spreadsheet would run, and leaves numbers alone", () => {
	for (const start of ["=", "+", "-", "@", "\t", "\r"]) {
		const line = toCsv([ev({ name: `${start}cmd` })], false);
		assert.ok(line.includes(`'${start}cmd`), JSON.stringify(line));
	}
	const cells = toCsv([ev({ value: -5, item: "|pipe", currency: " =x" })], false).split(",");
	assert.ok(cells.includes("-5"), "a negative number is a number");
	assert.ok(cells.includes("|pipe") && cells.includes(" =x"), "only the listed first characters count");
});

test("CSV has a header, quotes as RFC 4180 says, and holds fields as a JSON column", () => {
	const csv = toCsv(
		[
			ev({ name: 'say "hi", then\nleave', fields: { score: 10, mode: "hard" }, value: 1.5, country: "FR" }),
			ev({ install: "i2" }),
		],
		true,
	);
	const lines = csv.split("\r\n");
	assert.equal(
		lines[0],
		"install,session,platform,runtime,version,country,type,name,status,value,item,currency,fields,detail,ts,day",
	);
	assert.equal(
		csv,
		[
			lines[0],
			'i1,s1,ios,app,2.0,FR,design,"say ""hi"", then\nleave",,1.5,,,"{""score"":10,""mode"":""hard""}",,1764547200000,2025-12-01',
			"i2,s1,ios,app,2.0,,design,tap,,,,,,,1764547200000,2025-12-01",
			"",
		].join("\r\n"),
	);
	assert.equal(toCsv([ev()], false).split("\r\n").length, 2, "no header when not asked, and one line per event");
	assert.equal(toCsv([], false), "");
});

test("NDJSON is one event per line with its fields nested", () => {
	const text = toNdjson([ev({ fields: { score: 10 } }), ev({ install: "i2", name: "a\nb" })]);
	const lines = text.split("\n");
	assert.equal(lines.length, 3);
	assert.equal(lines[2], "", "every line ends with a newline");
	assert.deepEqual(JSON.parse(lines[0]), ev({ fields: { score: 10 } }));
	assert.deepEqual(JSON.parse(lines[1]), ev({ install: "i2", name: "a\nb" }));
	assert.equal(toNdjson([]), "");
});
