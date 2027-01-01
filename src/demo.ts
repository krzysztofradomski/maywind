// A believable sample game, generated inside the Worker so a fresh deployment has something to explore.
// The story it tells: version 1.1.0 (20 days ago) made level 6 easier and brought a launch spike, but shipped an iOS
// crash that 1.1.1 fixed; an A/B test on level 6 difficulty has been running for two weeks.
import { PERF_BOOT, PERF_MEMORY } from "../sdk/wire.ts";
import { publishConfig, saveExperiment } from "./config.ts";
import { type Assignment, append, type EventRow, eraseProject, projectQuery, setUpGame } from "./db.ts";
import { fingerprint } from "./fingerprint.ts";

export const DEMO_ID = "demo";
const DEMO_KEY = "pk_demo";
export const DEMO_PARTS = 12;
const PER_PART = 190;
const DAYS = 90;
const DAY = 86400000;

const rng = (seed: number) => () => {
	seed = (seed + 0x6d2b79f5) | 0;
	let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
	t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(r: () => number, items: [T, number][]): T => {
	let x = r() * items.reduce((n, [, w]) => n + w, 0);
	for (const [v, w] of items) {
		x -= w;
		if (x < 0) return v;
	}
	return items[0][0];
};

// Where the demo's players are: the OS and whether they play in a browser (itch.io) or an installed app (the App
// Store, Google Play, Steam, the Steam Deck).
const WHERE: [[string, string], number][] = [
	[["windows", "browser"], 20],
	[["macos", "browser"], 8],
	[["android", "browser"], 7],
	[["ios", "browser"], 6],
	[["linux", "browser"], 2],
	[["other", "browser"], 2],
	[["ios", "app"], 28],
	[["android", "app"], 12],
	[["windows", "app"], 10],
	[["linux", "app"], 3],
	[["macos", "app"], 2],
];
const COUNTRIES: [string, number][] = [
	["US", 28],
	["DE", 10],
	["GB", 8],
	["PL", 7],
	["FR", 6],
	["BR", 6],
	["JP", 5],
	["CA", 5],
	["IN", 5],
	["ES", 4],
	["IT", 3],
	["NL", 3],
	["AU", 3],
	["KR", 3],
	["SE", 2],
	["MX", 2],
];
// How likely a player is to come back: browser players least, desktop app players (Steam) most.
const returns = (p: Player) =>
	p.runtime === "browser" ? 0.36 : p.platform === "ios" ? 0.47 : p.platform === "android" ? 0.4 : 0.52;
// The heroes a player picks from, and the difficulty their level has reached: sent as fields on purchases and
// custom events. Both follow from the player alone, so they draw nothing from the random stream.
const HEROES = ["kiya", "tomo", "wren", "oku"];
const heroOf = (id: string) =>
	HEROES[Array.from(id, (c) => c.charCodeAt(0)).reduce((n, c) => n + c, 0) % HEROES.length];
// Where the browser players of the demo first came from, by the player's number.
const SOURCES = ["itch.io", "direct", "reddit.com", "itch.io", "newsletter", "direct", "itch.io", "reddit.com"];
const difficultyOf = (level: number) => (level >= 8 ? "hard" : level >= 4 ? "normal" : "easy");

// The errors the generator makes, with the stack each arrives with (the generator sends the message only; seedDemo adds
// the rest, and its fingerprint from the Worker's own code). TypeError was fixed in 1.0.1 and is back in later
// versions (a regression); the WebGL crash was fixed in 1.1.1; the audio warning has never been looked at.
export const DEMO_ERRORS = [
	{
		message: "WebGL: CONTEXT_LOST_WEBGL: loseContext: context lost",
		detail:
			"Error: WebGL: CONTEXT_LOST_WEBGL: loseContext: context lost\n    at Renderer.draw (render.ts:212:9)\n    at Game.frame (game.ts:88:5)\n    at loop (main.ts:31:3)",
		fields: { stage: "level-06", fps: 12 },
		resolved: { daysAgo: 10, versions: ["1.1.0"], note: "Fixed in 1.1.1: the context is recreated after it is lost." },
	},
	{
		message: "TypeError: Cannot read properties of undefined (reading 'position')",
		detail:
			"TypeError: Cannot read properties of undefined (reading 'position')\n    at Kite.update (kite.ts:57:21)\n    at World.step (world.ts:140:13)\n    at loop (main.ts:31:3)",
		fields: { stage: "level-04" },
		resolved: { daysAgo: 28, versions: ["1.0.0", "1.0.1"], note: "Guarded the lookup in Kite.update." },
	},
	{
		message: "Audio playback was blocked until the first tap",
		detail:
			"NotAllowedError: play() failed because the user didn't interact with the document first.\n    at AudioBus.play (audio.ts:73:11)\n    at Menu.open (menu.ts:19:7)",
		fields: null,
		resolved: null,
	},
];

const WIN = [0.97, 0.95, 0.93, 0.9, 0.87, 0.34, 0.86, 0.84, 0.82, 0.8, 0.78, 0.76];
const PACKS: [[string, number], number][] = [
	[["coin_pack_small", 1.99], 60],
	[["coin_pack_large", 9.99], 15],
	[["remove_ads", 3.99], 20],
	[["starter_bundle", 4.99], 25],
];

// day index 0 = DAYS-1 days ago, DAYS-1 = today
const daysAgo = (d: number) => DAYS - 1 - d;
const versionOn = (d: number) =>
	daysAgo(d) > 38 ? "1.0.0" : daysAgo(d) > 20 ? "1.0.1" : daysAgo(d) > 12 ? "1.1.0" : "1.1.1";
const firstDayWeight = (d: number) =>
	(1 + d / 110) * (daysAgo(d) <= 20 && daysAgo(d) >= 15 ? 2.6 : 1) * ([0, 6].includes((d + 3) % 7) ? 1.25 : 1);

type Player = {
	id: string;
	platform: string;
	runtime: string;
	country: string;
	source?: string | null;
	level: number;
	coins: number;
	payer: boolean;
	variant: string | null;
	mood: number;
	quit?: boolean;
};

// One play session. `pace` is the gap between events in ms; `end` caps timestamps (nothing lands in the future unless asked).
function session(
	r: () => number,
	p: Player,
	version: string,
	t0: number,
	end: number,
	first: boolean,
	pace: [number, number],
	out: EventRow[],
) {
	const sid = `${p.id}-${Math.floor(r() * 1e9).toString(36)}`.padEnd(8, "0");
	let t = t0;
	const day = () => new Date(t).toISOString().slice(0, 10);
	const play = { hero: heroOf(p.id), difficulty: difficultyOf(p.level) };
	const ev = (
		type: string,
		name: string | null = null,
		status: string | null = null,
		value: number | null = null,
		item: string | null = null,
		currency: string | null = null,
	) => {
		t += pace[0] + Math.floor(r() * pace[1]);
		if (t > end) t = end;
		out.push({
			install_id: p.id,
			session_id: sid,
			platform: p.platform,
			runtime: p.runtime,
			version,
			type,
			name,
			status,
			value,
			item,
			currency,
			fields: type === "business" || type === "design" ? JSON.stringify(play) : null,
			detail: null,
			fp: null,
			country: p.country,
			source: p.source,
			ts: t,
			day: day(),
		});
	};
	ev("session_start");
	if (first) ev("design", r() < 0.35 ? "tutorial:skip" : "tutorial:complete");
	const easier = version.startsWith("1.1");
	let fails = 0;
	for (let k = 0, tries = 2 + Math.floor(r() * 4); k < tries && p.level <= WIN.length; k++) {
		const stage = `level-${String(p.level).padStart(2, "0")}`;
		ev("progress", stage, "start");
		let win = WIN[p.level - 1];
		if (p.level === 6) win += (easier ? 0.12 : 0) + (p.variant === "easier" ? 0.2 : 0);
		if (r() < win) {
			ev("progress", stage, "complete", 500 + Math.floor(r() * 1500) + p.level * 120);
			const reward = 40 + p.level * 10;
			ev("resource", "coins", "source", reward, "level_reward");
			p.coins += reward;
			p.level++;
			fails = 0;
		} else {
			ev("progress", stage, "fail", Math.floor(r() * 400));
			if (++fails >= 2) {
				p.mood *= 0.8;
				if (r() < (1 - win) * 0.7) p.quit = true; // gives up on the game
				if (p.quit || r() < 0.6) break;
			}
			if (!p.payer && r() < 0.25) {
				ev("ad", "revive", "show", Math.round((0.004 + r() * 0.02) * 1000) / 1000, r() < 0.6 ? "admob" : "unity");
				if (r() < 0.8) ev("ad", "revive", "reward", null, "admob");
			}
		}
	}
	if (r() < 0.32) {
		ev("design", "shop:open");
		if (p.coins >= 200 && r() < 0.5) {
			const what = r() < 0.6 ? "powerup" : "kite_skin";
			const cost = what === "powerup" ? 200 : 450;
			if (p.coins >= cost) {
				ev("resource", "coins", "sink", cost, what);
				ev("design", "shop:buy", null, cost);
				p.coins -= cost;
			}
		}
		if (p.payer && r() < 0.5) {
			const [item, price] = pick(r, PACKS);
			ev("business", item, null, price, fails ? "level_fail" : "shop", "USD");
			if (item.startsWith("coin")) {
				const got = item.endsWith("large") ? 6000 : 1000;
				ev("resource", "coins", "source", got, "purchase");
				p.coins += got;
			}
		}
	}
	if (r() < 0.12) ev("design", "settings:music_off");
	if (r() < 0.06) ev("design", "ui:share");
	if (!p.payer && r() < 0.5)
		ev("ad", "level_end", "show", Math.round((0.003 + r() * 0.012) * 1000) / 1000, r() < 0.6 ? "admob" : "unity");
	if (version === "1.1.0" && p.platform === "ios" && r() < 0.16)
		ev("error", "WebGL: CONTEXT_LOST_WEBGL: loseContext: context lost", "critical");
	else if (r() < 0.012) ev("error", "TypeError: Cannot read properties of undefined (reading 'position')", "error");
	else if (r() < 0.02) ev("error", "Audio playback was blocked until the first tap", "warning");
	// What the SDK measures by itself, on a third of sessions. Its own random stream, so the rest of the story is unchanged.
	// Android is the slow platform, and 1.1.0's iOS rendering bug shows up as dropped frames until 1.1.1.
	const m = rng(t0 % 2147483647);
	if (m() < 0.34) {
		const slow = p.platform === "android" ? 1.7 : p.runtime === "browser" ? 1.15 : 1;
		const janky = version === "1.1.0" && p.platform === "ios";
		const fps = Math.max(12, (janky ? 34 : 58) - m() * m() * (janky ? 18 : 22) * slow);
		const perf: [string, number][] = [
			["ttfb", 90 + m() * m() * 700 * slow],
			["fcp", 500 + m() * m() * 1800 * slow],
			["lcp", 900 + m() * m() * 4200 * slow],
			["load", 1400 + m() * m() * 5200 * slow],
			["inp", 40 + m() * m() * 380 * slow * (janky ? 2 : 1)],
			["cls", Math.round(m() * m() * 0.22 * 1000) / 1000],
			["fps", Math.round(fps * 10) / 10],
			["slow_frames", Math.round(Math.max(0, (60 - fps) / 60) * 40 * 10) / 10],
			// Drawn last so the values above stay what they were.
			[PERF_BOOT, 1800 + m() * m() * 5500 * slow],
			[PERF_MEMORY, 180 + m() * m() * 520 * slow * (janky ? 1.4 : 1)],
		];
		for (const [name, value] of perf)
			out.push({
				install_id: p.id,
				session_id: sid,
				platform: p.platform,
				runtime: p.runtime,
				version,
				type: "perf",
				name,
				status: null,
				value: name === "cls" || name === "fps" || name === "slow_frames" ? value : Math.round(value),
				item: null,
				currency: null,
				fields: null,
				detail: null,
				fp: null,
				country: p.country,
				ts: t,
				day: day(),
			});
	}
	ev("session_end", null, null, t - t0);
	return t;
}

export async function seedDemo(env: Env, part: number) {
	const db = env.DB;
	if (part === 0) {
		await eraseProject(db, env.KEYS, DEMO_ID, { reset: true });
		await setUpGame(db, env.KEYS, "Paper Kites (demo)", "demo", { id: DEMO_ID, key: DEMO_KEY });
	}
	const r = rng(1000 + part);
	const now = Date.now();
	const start = Math.floor(now / DAY) * DAY - (DAYS - 1) * DAY; // midnight UTC, DAYS-1 days ago
	const weights: [number, number][] = Array.from({ length: DAYS }, (_, d) => [d, firstDayWeight(d)]);
	const rows: EventRow[] = [],
		assigned: Assignment[] = [];

	for (let j = 0; j < PER_PART; j++) {
		const firstDay = pick(r, weights);
		const [platform, runtime] = pick(r, WHERE);
		const p: Player = {
			id: `demo${String(part).padStart(2, "0")}${String(j).padStart(4, "0")}`,
			platform,
			runtime,
			country: pick(r, COUNTRIES),
			source: runtime === "browser" ? SOURCES[j % SOURCES.length] : null,
			level: 1,
			coins: 0,
			payer: r() < 0.1,
			variant: daysAgo(firstDay) <= 14 ? (r() < 0.5 ? "control" : "easier") : null,
			mood: 1,
		};
		const day0 = new Date(start + firstDay * DAY).toISOString().slice(0, 10);
		if (p.variant) assigned.push({ experiment: "level6_difficulty", install_id: p.id, variant: p.variant, day: day0 });
		for (let d = firstDay; d < DAYS; d++) {
			const n = d - firstDay;
			const version = versionOn(d);
			const boost = (version.startsWith("1.1") ? 1.18 : 1) * (p.variant === "easier" ? 1.1 : 1) * p.mood;
			if (p.quit) break;
			if (n > 0 && r() > Math.min(0.9, returns(p) * n ** -0.52 * boost)) continue;
			const dayStart = start + d * DAY;
			const dayEnd = Math.min(dayStart + DAY, now) - 1;
			// A day's sessions in time order, each starting after the one before has ended.
			const starts = Array.from(
				{ length: 1 + (r() < 0.45 ? 1 : 0) + (r() < 0.15 ? 1 : 0) },
				() => dayStart + Math.floor(r() * Math.max(1, dayEnd - dayStart - 15 * 60000)),
			).sort((a, b) => a - b);
			let free = 0;
			starts.forEach((start, s) => {
				const t0 = Math.max(start, free);
				if (t0 >= dayEnd - 60000) return;
				free = session(r, p, version, t0, dayEnd, n === 0 && s === 0, [8000, 70000], rows) + 120000;
			});
		}
	}
	// The generator names its errors only; each gets its stack, fields and the Worker's own fingerprint.
	for (const e of DEMO_ERRORS) {
		const fp = await fingerprint(e.message, e.detail);
		for (const row of rows)
			if (row.type === "error" && row.name === e.message) {
				row.detail = e.detail;
				row.fp = fp;
				row.fields = e.fields && JSON.stringify(e.fields);
			}
	}
	await append(db, DEMO_ID, rows, assigned, { generated: true });

	if (part === DEMO_PARTS - 1) {
		await publishConfig(
			db,
			env.KEYS,
			DEMO_ID,
			{
				level6_wind_speed: 1,
				daily_reward_coins: 100,
				shop_discount_percent: 0,
				show_revive_ad: true,
				welcome_message: "Good flying weather today",
			},
			"Launch settings",
		);
		await publishConfig(
			db,
			env.KEYS,
			DEMO_ID,
			{
				level6_wind_speed: 1,
				daily_reward_coins: 150,
				shop_discount_percent: 0,
				show_revive_ad: true,
				welcome_message: "Good flying weather today",
			},
			"Bigger daily reward",
		);
		await saveExperiment(db, env.KEYS, DEMO_ID, {
			id: "level6_difficulty",
			name: "Is level 6 too hard?",
			status: "running",
			goal: "shop:buy",
			variants: [
				{ name: "control", weight: 1, values: {} },
				{ name: "easier", weight: 1, values: { level6_wind_speed: 0.8 } },
			],
		});
		await db
			.prepare("UPDATE experiments SET started_at = ? WHERE project_id = ? AND id = 'level6_difficulty'")
			.bind(now - 14 * DAY, DEMO_ID)
			.run();
	}
	return rows.length;
}

// Players "arriving" over the next 90 seconds, so the live view has something to show on a deployment with no traffic.
// The live query only returns events whose time has come, so these appear one by one.
// `now` is where the 90 seconds start. The build passes the moment it records from, so a clock that moves on in
// between (a busy machine) can't push the last events past the end of the Live page's loop.
export async function simulateLive(env: Env, now = Date.now()) {
	const r = rng(now % 2147483647);
	const rows: EventRow[] = [];
	// Returning players: installs the demo already has, so nothing is added to its history or its new-install cohorts.
	const known = await projectQuery<{ install_id: string; platform: string; runtime: string; country: string | null }>(
		env.DB,
		DEMO_ID,
		"SELECT install_id, platform, runtime, country FROM inst WHERE first_day < :recent ORDER BY RANDOM() LIMIT 22",
		{ recent: new Date(now - 2 * DAY).toISOString().slice(0, 10) },
	);
	for (let j = 0; j < 22; j++) {
		const who = known[j];
		const [platform, runtime] = who ? [who.platform, who.runtime] : pick(r, WHERE);
		const p: Player = {
			id: who?.install_id ?? `live${now.toString(36)}${String(j).padStart(2, "0")}`,
			platform,
			runtime,
			country: who?.country ?? pick(r, COUNTRIES),
			level: 1 + Math.floor(r() * r() * 9),
			coins: Math.floor(r() * 600),
			payer: r() < 0.15,
			variant: null,
			mood: 1,
		};
		for (
			let s = 0, t0 = now + Math.floor(r() * 30000);
			s < 2 && t0 < now + 85000;
			s++, t0 += 25000 + Math.floor(r() * 20000)
		) {
			session(r, p, "1.1.1", t0, now + 90000, false, [1500, 5000], rows);
		}
	}
	await append(env.DB, DEMO_ID, rows, [], { generated: true });
	return rows.length;
}
