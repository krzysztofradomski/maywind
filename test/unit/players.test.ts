// One player's events session by session, and the players seen last (src/players.ts), with their routes.

import assert from "node:assert/strict";
import { test } from "node:test";
import { append, type EventRow } from "../../src/db.ts";
import type { OnePlayer, RecentPlayer } from "../../src/player-types.ts";
import { MAX_PLAYER_EVENTS, onePlayer, recentPlayers } from "../../src/players.ts";
import { api, type Created, env, type Refusal, useWorker } from "../worker.ts";

useWorker({ seed: true });

const at = (time: string) => Date.parse(`2026-12-${time}Z`);
const row = (install: string, session: string, ts: number, over: Partial<EventRow> = {}): EventRow => ({
	install_id: install,
	session_id: session,
	platform: "ios",
	runtime: "app",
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
	country: "PL",
	ts,
	day: new Date(ts).toISOString().slice(0, 10),
	...over,
});
const newGame = async (name: string) =>
	(await api<Created>("/games", { method: "POST", body: { name } })).body as Created;

test("a player's events come back session by session, the newest session first and each in the order it happened", async () => {
	const { id } = await newGame("Sessions");
	await append(env.DB, id, [
		row("install-one", "s-old", at("01T10:00:00"), { type: "session_start", name: null }),
		// Sent late: it happened before the event stored ahead of it.
		row("install-one", "s-old", at("01T10:05:00"), { type: "error", name: "Boom", status: "error", detail: "at a.js" }),
		row("install-one", "s-old", at("01T10:02:00"), { fields: '{"hero":"kiya"}', value: 3 }),
		row("install-two", "s-other", at("01T10:03:00")),
		row("install-one", "s-new", at("03T09:00:00"), { version: "1.1.0", type: "session_start", name: null }),
	]);
	await append(env.DB, "A", [row("install-one", "s-foreign", at("04T09:00:00"))]);
	const found = await onePlayer(env.DB, id, "install-one");
	assert.ok(found);
	assert.deepEqual(found.install, {
		install: "install-one",
		first_day: "2026-12-01",
		platform: "ios",
		runtime: "app",
		version: "1.0.0",
		country: "PL",
		source: null,
	});
	assert.equal(found.more, false);
	assert.deepEqual(
		found.sessions.map((s) => [s.session, s.version, s.from, s.to, s.events.length]),
		[
			["s-new", "1.1.0", at("03T09:00:00"), at("03T09:00:00"), 1],
			["s-old", "1.0.0", at("01T10:00:00"), at("01T10:05:00"), 3],
		],
	);
	const old = found.sessions[1].events;
	assert.deepEqual(
		old.map((e) => e.type),
		["session_start", "design", "error"],
	);
	assert.deepEqual(old[1], {
		ts: at("01T10:02:00"),
		type: "design",
		name: "tap",
		status: null,
		value: 3,
		item: null,
		currency: null,
		fields: '{"hero":"kiya"}',
		detail: null,
	});
	assert.equal(old[2].detail, "at a.js");
	assert.equal(await onePlayer(env.DB, id, "install-none"), null);
	assert.equal(await onePlayer(env.DB, "B", "install-one"), null, "another game's player is nobody here");
});

test("a player with a long history shows the latest events, and reads no more than those", async () => {
	const { id } = await newGame("Long");
	const many = MAX_PLAYER_EVENTS + 500;
	await append(
		env.DB,
		id,
		Array.from({ length: many }, (_, i) =>
			row("install-long", `s-${Math.floor(i / 100)}`, at("05T00:00:00") + i * 1000),
		),
	);
	let read = 0;
	const counting = new Proxy(env.DB, {
		get(target, key) {
			if (key !== "prepare") {
				const value: unknown = Reflect.get(target, key);
				return typeof value === "function" ? value.bind(target) : value;
			}
			return (sql: string) => ({
				bind: (...values: unknown[]) => ({
					all: async () => {
						const r = await target
							.prepare(sql)
							.bind(...values)
							.all();
						read += r.meta.rows_read;
						return r;
					},
				}),
			});
		},
	});
	const found = await onePlayer(counting, id, "install-long");
	assert.equal(found?.more, true);
	assert.equal(
		found?.sessions.reduce((n, s) => n + s.events.length, 0),
		MAX_PLAYER_EVENTS,
	);
	assert.equal(found?.sessions[0].events.at(-1)?.ts, at("05T00:00:00") + (many - 1) * 1000, "the newest is there");
	assert.ok(read <= 2 * MAX_PLAYER_EVENTS + 10, `${read} rows read`);
});

test("the players seen last are listed newest first, with what the game's latest events say of each", async () => {
	const { id } = await newGame("Recent");
	assert.deepEqual(await recentPlayers(env.DB, id, at("10T00:00:00")), []);
	await append(env.DB, id, [
		row("install-early", "s-1", at("01T10:00:00")),
		row("install-late", "s-2", at("02T10:00:00"), { version: "1.0.0" }),
		row("install-late", "s-3", at("03T10:00:00"), { version: "1.1.0", type: "error", name: "Boom" }),
		row("install-early", "s-1", at("01T10:01:00")),
		row("install-clock", "s-4", at("20T10:00:00")),
	]);
	assert.deepEqual(await recentPlayers(env.DB, id, at("10T00:00:00")), [
		{
			install: "install-late",
			last_ts: at("03T10:00:00"),
			platform: "ios",
			version: "1.1.0",
			country: "PL",
			sessions: 2,
			errors: 1,
		},
		{
			install: "install-early",
			last_ts: at("01T10:01:00"),
			platform: "ios",
			version: "1.0.0",
			country: "PL",
			sessions: 1,
			errors: 0,
		},
	]);
});

test("the routes serve a player to members who analyse, and refuse an id that is none", async () => {
	const { id, key } = await newGame("Routes");
	assert.ok(key);
	await append(env.DB, id, [row("install-route", "s-1", Date.now() - 1000)]);
	const list = await api<{ players: RecentPlayer[] }>(`/games/${id}/recent-installs`);
	assert.deepEqual(
		list.body.players.map((p) => p.install),
		["install-route"],
	);
	const one = await api<OnePlayer>(`/games/${id}/installs/install-route`);
	assert.equal(one.body.sessions.length, 1);
	assert.equal((await api<Refusal>(`/games/${id}/installs/install-none`)).status, 404);
	assert.equal((await api<Refusal>(`/games/${id}/installs/short`)).status, 400);
});
