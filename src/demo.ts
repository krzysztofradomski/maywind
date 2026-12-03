// A believable sample game, generated inside the Worker so a fresh deployment has something to explore.
// The story it tells: version 1.1.0 (20 days ago) made level 6 easier and brought a launch spike, but shipped an iOS
// crash that 1.1.1 fixed; an A/B test on level 6 difficulty has been running for two weeks.
import { publishConfig, saveExperiment } from "./config.ts";
import { setUpGame } from "./db.ts";

export const DEMO_ID = "demo";
export const DEMO_KEY = "pk_demo";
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
  for (const [v, w] of items) if ((x -= w) < 0) return v;
  return items[0][0];
};

const PLATFORMS: [string, number][] = [["web", 45], ["ios", 28], ["steam", 15], ["android", 12]];
const COUNTRIES: [string, number][] = [["US", 28], ["DE", 10], ["GB", 8], ["PL", 7], ["FR", 6], ["BR", 6], ["JP", 5], ["CA", 5], ["IN", 5], ["ES", 4], ["IT", 3], ["NL", 3], ["AU", 3], ["KR", 3], ["SE", 2], ["MX", 2]];
const RETURN: Record<string, number> = { web: 0.36, ios: 0.47, steam: 0.52, android: 0.4 };
const WIN = [0.97, 0.95, 0.93, 0.9, 0.87, 0.34, 0.86, 0.84, 0.82, 0.8, 0.78, 0.76];
const PACKS: [[string, number], number][] = [[["coin_pack_small", 1.99], 60], [["coin_pack_large", 9.99], 15], [["remove_ads", 3.99], 20], [["starter_bundle", 4.99], 25]];

// day index 0 = DAYS-1 days ago, DAYS-1 = today
const daysAgo = (d: number) => DAYS - 1 - d;
const versionOn = (d: number) => (daysAgo(d) > 38 ? "1.0.0" : daysAgo(d) > 20 ? "1.0.1" : daysAgo(d) > 12 ? "1.1.0" : "1.1.1");
const firstDayWeight = (d: number) => (1 + d / 110) * (daysAgo(d) <= 20 && daysAgo(d) >= 15 ? 2.6 : 1) * ([0, 6].includes((d + 3) % 7) ? 1.25 : 1);

type Row = (string | number | null)[];
type Player = { id: string; platform: string; country: string; level: number; coins: number; payer: boolean; variant: string | null; mood: number; quit?: boolean };
const lit = (v: string | number | null) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${v.replaceAll("'", "''")}'`);

// One play session. `pace` is the gap between events in ms; `end` caps timestamps (nothing lands in the future unless asked).
function session(r: () => number, p: Player, version: string, t0: number, end: number, first: boolean, pace: [number, number], out: Row[]) {
  const sid = `${p.id}-${Math.floor(r() * 1e9).toString(36)}`.padEnd(8, "0");
  let t = t0;
  const day = () => new Date(t).toISOString().slice(0, 10);
  const ev = (type: string, name: string | null = null, status: string | null = null, value: number | null = null, item: string | null = null, currency: string | null = null) => {
    t += pace[0] + Math.floor(r() * pace[1]);
    if (t > end) t = end;
    out.push([DEMO_ID, p.id, sid, p.platform, version, type, name, status, value, item, currency, p.country, t, day()]);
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
      p.coins += reward; p.level++; fails = 0;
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
      if (p.coins >= cost) { ev("resource", "coins", "sink", cost, what); ev("design", "shop:buy", null, cost); p.coins -= cost; }
    }
    if (p.payer && r() < 0.5) {
      const [item, price] = pick(r, PACKS);
      ev("business", item, null, price, fails ? "level_fail" : "shop", "USD");
      if (item.startsWith("coin")) { const got = item.endsWith("large") ? 6000 : 1000; ev("resource", "coins", "source", got, "purchase"); p.coins += got; }
    }
  }
  if (r() < 0.12) ev("design", "settings:music_off");
  if (r() < 0.06) ev("design", "ui:share");
  if (!p.payer && r() < 0.5) ev("ad", "level_end", "show", Math.round((0.003 + r() * 0.012) * 1000) / 1000, r() < 0.6 ? "admob" : "unity");
  if (version === "1.1.0" && p.platform === "ios" && r() < 0.16) ev("error", "WebGL: CONTEXT_LOST_WEBGL: loseContext: context lost", "critical");
  else if (r() < 0.012) ev("error", "TypeError: Cannot read properties of undefined (reading 'position')", "error");
  else if (r() < 0.02) ev("error", "Audio playback was blocked until the first tap", "warning");
  ev("session_end", null, null, t - t0);
  return t;
}

function insertEvents(db: D1Database, rows: Row[]) {
  const head = "INSERT INTO events (project_id, install_id, session_id, platform, version, type, name, status, value, item, currency, country, ts, day) VALUES ";
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += 400) stmts.push(db.prepare(head + rows.slice(i, i + 400).map((r) => `(${r.map(lit).join(",")})`).join(",")));
  return stmts;
}

export async function seedDemo(env: Env, part: number) {
  const db = env.DB;
  if (part === 0) {
    await db.batch(["events", "install_log", "assignments", "experiments", "configs"].map((t) => db.prepare(`DELETE FROM ${t} WHERE project_id = ?`).bind(DEMO_ID)));
    await setUpGame(db, env.KEYS, "Paper Kites (demo)", "demo", { id: DEMO_ID, key: DEMO_KEY });
  }
  const r = rng(1000 + part);
  const now = Date.now();
  const start = Math.floor(now / DAY) * DAY - (DAYS - 1) * DAY; // midnight UTC, DAYS-1 days ago
  const weights: [number, number][] = Array.from({ length: DAYS }, (_, d) => [d, firstDayWeight(d)]);
  const rows: Row[] = [], installs: Row[] = [], assigned: Row[] = [];

  for (let j = 0; j < PER_PART; j++) {
    const firstDay = pick(r, weights);
    const p: Player = {
      id: `demo${String(part).padStart(2, "0")}${String(j).padStart(4, "0")}`,
      platform: pick(r, PLATFORMS), country: pick(r, COUNTRIES), level: 1, coins: 0,
      payer: r() < 0.1, variant: daysAgo(firstDay) <= 14 ? (r() < 0.5 ? "control" : "easier") : null, mood: 1,
    };
    const day0 = new Date(start + firstDay * DAY).toISOString().slice(0, 10);
    installs.push([DEMO_ID, p.id, day0, p.platform, versionOn(firstDay), p.country]);
    if (p.variant) assigned.push([DEMO_ID, "level6_difficulty", p.id, p.variant, day0]);
    for (let d = firstDay; d < DAYS; d++) {
      const n = d - firstDay;
      const version = versionOn(d);
      const boost = (version.startsWith("1.1") ? 1.18 : 1) * (p.variant === "easier" ? 1.1 : 1) * p.mood;
      if (p.quit) break;
      if (n > 0 && r() > Math.min(0.9, RETURN[p.platform] * Math.pow(n, -0.52) * boost)) continue;
      const dayStart = start + d * DAY;
      const dayEnd = Math.min(dayStart + DAY, now) - 1;
      // A day's sessions in time order, each starting after the one before has ended.
      const starts = Array.from({ length: 1 + (r() < 0.45 ? 1 : 0) + (r() < 0.15 ? 1 : 0) }, () => dayStart + Math.floor(r() * Math.max(1, dayEnd - dayStart - 15 * 60000))).sort((a, b) => a - b);
      let free = 0;
      starts.forEach((start, s) => {
        const t0 = Math.max(start, free);
        if (t0 >= dayEnd - 60000) return;
        free = session(r, p, version, t0, dayEnd, n === 0 && s === 0, [8000, 70000], rows) + 120000;
      });
    }
  }
  await db.batch([
    db.prepare("INSERT INTO install_log (project_id, install_id, first_day, platform, version, country) VALUES " + installs.map((x) => `(${x.map(lit).join(",")})`).join(",")),
    ...(assigned.length ? [db.prepare("INSERT INTO assignments (project_id, experiment, install_id, variant, day) VALUES " + assigned.map((x) => `(${x.map(lit).join(",")})`).join(","))] : []),
    ...insertEvents(db, rows),
  ]);

  if (part === DEMO_PARTS - 1) {
    await publishConfig(db, env.KEYS, DEMO_ID, { level6_wind_speed: 1, daily_reward_coins: 100, shop_discount_percent: 0, show_revive_ad: true, welcome_message: "Good flying weather today" }, "Launch settings");
    await publishConfig(db, env.KEYS, DEMO_ID, { level6_wind_speed: 1, daily_reward_coins: 150, shop_discount_percent: 0, show_revive_ad: true, welcome_message: "Good flying weather today" }, "Bigger daily reward");
    await saveExperiment(db, env.KEYS, DEMO_ID, {
      id: "level6_difficulty", name: "Is level 6 too hard?", status: "running", goal: "shop:buy",
      variants: [{ name: "control", weight: 1, values: {} }, { name: "easier", weight: 1, values: { level6_wind_speed: 0.8 } }],
    });
    await db.prepare("UPDATE experiments SET started_at = ? WHERE project_id = ? AND id = 'level6_difficulty'").bind(now - 14 * DAY, DEMO_ID).run();
  }
  return rows.length;
}

// Players "arriving" over the next 90 seconds, so the live view has something to show on a deployment with no traffic.
// The live query only returns events whose time has come, so these appear one by one.
export async function simulateLive(env: Env) {
  const now = Date.now();
  const r = rng(now % 2147483647);
  const rows: Row[] = [], installs: Row[] = [];
  const day = new Date(now - 45 * DAY).toISOString().slice(0, 10); // returning players, so they don't distort new-install cohorts
  for (let j = 0; j < 22; j++) {
    const p: Player = {
      id: `live${now.toString(36)}${String(j).padStart(2, "0")}`, platform: pick(r, PLATFORMS), country: pick(r, COUNTRIES),
      level: 1 + Math.floor(r() * r() * 9), coins: Math.floor(r() * 600), payer: r() < 0.15, variant: null, mood: 1,
    };
    installs.push([DEMO_ID, p.id, day, p.platform, "1.1.1", p.country]);
    for (let s = 0, t0 = now + Math.floor(r() * 30000); s < 2 && t0 < now + 85000; s++, t0 += 25000 + Math.floor(r() * 20000)) {
      session(r, p, "1.1.1", t0, now + 90000, false, [1500, 5000], rows);
    }
  }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO install_log (project_id, install_id, first_day, platform, version, country) VALUES " + installs.map((x) => `(${x.map(lit).join(",")})`).join(",")),
    ...insertEvents(env.DB, rows),
  ]);
  return rows.length;
}
