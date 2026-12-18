// Alerts (src/alerts.ts, src/jobs/alerts.ts): a rule over a game's numbers, checked on a schedule, that tells a channel
// once when it starts firing, again every 24 hours while it keeps firing, and once when it is back to normal. Every
// value comes from the metric runners or the error groups. The games here are built from real events, so the numbers
// are the ones the dashboards show.

import assert from "node:assert/strict";
import { mock, type TestContext, test } from "node:test";
import {
	checkAlertRule,
	evaluate,
	evaluationQueries,
	MAX_ALERTS,
	MAX_FAST_ALERTS,
	transition,
} from "../../src/alerts.ts";
import { type Assignment, append, type EventRow } from "../../src/db.ts";
import { putSetting, runDue } from "../../src/jobs.ts";
import { api, type Created, countingQueries, env, oneRow, type Refusal, useWorker } from "../worker.ts";

useWorker();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
// Midnight UTC today, and noon of the day `n` days before it.
const midnight = Date.parse(dayOf(Date.now()));
const noon = (n: number) => midnight - n * DAY + 12 * HOUR;

// One event as a game would send it.
const event = (install: string, ts: number, over: Partial<EventRow> = {}): EventRow => ({
	install_id: install,
	session_id: `s-${install}-${dayOf(ts)}`,
	platform: "windows",
	runtime: "browser",
	version: "1.0.0",
	type: "progress",
	name: "level-1",
	status: "complete",
	value: null,
	item: null,
	currency: null,
	fields: null,
	detail: null,
	fp: null,
	country: null,
	ts,
	day: dayOf(ts),
	...over,
});
const newGame = async (name: string) => (await api<Created>("/games", { method: "POST", body: { name } })).body.id;
// A game where `perDay(n)` installs played on the day n days ago, each once, for n from 1 to `days`.
async function playedDaily(name: string, days: number, perDay: (n: number) => number, errors = false) {
	const id = await newGame(name);
	const events: EventRow[] = [];
	for (let n = 1; n <= days; n++)
		for (let i = 0; i < perDay(n); i++) {
			events.push(event(`d${n}-i${i}`, noon(n)));
			if (errors) events.push(event(`d${n}-i${i}`, noon(n), { type: "error", status: "error", name: "boom" }));
		}
	await append(env.DB, id, events);
	return id;
}

// --- when to notify

test("transition fires once, reminds after 24h, resolves once", () => {
	const t0 = Date.parse("2026-12-03T10:00Z");
	const told = (state: string, last_notified: number | null) => ({ state, told: state, last_notified });
	assert.equal(transition(told("ok", null), true, t0, null), "notify_fire");
	assert.equal(transition(told("firing", t0), true, t0 + 3600e3, null), "none");
	assert.equal(transition(told("firing", t0), true, t0 + 24 * 3600e3, null), "notify_reminder");
	assert.equal(transition(told("firing", t0), false, t0 + 60e3, null), "notify_resolve");
	assert.equal(transition(told("ok", t0), false, t0 + 60e3, null), "none");
	// Muted while it started: nothing was said, so the first check after the mute says it.
	assert.equal(transition({ state: "firing", told: "ok", last_notified: null }, true, t0, null), "notify_reminder");
	// Got better while muted after its firing was told: the first check after the mute says it is over.
	assert.equal(
		transition({ state: "ok", told: "firing", last_notified: t0 }, false, t0 + 3600e3, null),
		"notify_resolve",
	);
	// Muted through both its firing and its end: nothing to take back.
	assert.equal(transition({ state: "ok", told: "ok", last_notified: null }, false, t0, null), "none");
});

test("a daily alert reminds at its first check of each new daily period, whatever the time of that check", () => {
	// alerts-daily's periods start at 01:00 UTC; the checks land when the job gets to them.
	const at = (iso: string) => Date.parse(iso);
	const period = (iso: string) => at(`${iso.slice(0, 10)}T01:00Z`);
	const step = (last: string, now: string) =>
		transition({ state: "firing", told: "firing", last_notified: at(last) }, true, at(now), period(now));
	// Told at 01:20; the next day's check comes earlier, at 01:05, under 24 hours later: still a new day's reminder.
	assert.equal(step("2026-12-03T01:20Z", "2026-12-04T01:05Z"), "notify_reminder");
	// And the day after, at 01:10.
	assert.equal(step("2026-12-04T01:05Z", "2026-12-05T01:10Z"), "notify_reminder");
	// A second check in the same period (a rerun) says nothing more.
	assert.equal(step("2026-12-04T01:05Z", "2026-12-04T09:00Z"), "none");
	// A fast alert keeps 24 hours between reminders.
	assert.equal(
		transition(
			{ state: "firing", told: "firing", last_notified: at("2026-12-03T01:20Z") },
			true,
			at("2026-12-04T01:05Z"),
			null,
		),
		"none",
	);
});

test("alerts-daily reminds once a day even when today's check runs earlier than yesterday's", async (t) => {
	const calls = posted(t);
	const id = await scratchGame(t, "Daily remind");
	const ch = await hook("Daily remind hook", "https://hooks.example.com/daily-remind");
	const made = await api<{ id: string }>(`/games/${id}/alerts`, {
		method: "POST",
		body: {
			name: "Few players",
			rule: { kind: "threshold", metric: "dau", window: "24h", op: "<", value: 1000 },
			channels: [ch],
		},
	});
	assert.equal(made.status, 201);
	const check = async (iso: string) => {
		const [ran] = await runDue(env, Date.parse(iso), "alerts-daily");
		assert.ok(ran.ok, ran.outcome);
		return calls.splice(0).map((c) => c.event);
	};
	assert.deepEqual(await check("2030-04-01T01:20Z"), ["alert.firing"]);
	assert.deepEqual(await check("2030-04-02T01:05Z"), ["alert.reminder"]);
	assert.deepEqual(await check("2030-04-03T01:10Z"), ["alert.reminder"]);
});

// --- what each kind sees

test("anomaly fires on a value 3 sd below the 28-day mean", async () => {
	// 9, 10 or 11 installs a day for a month, then 2 yesterday.
	const id = await playedDaily("Anomaly", 31, (n) => (n === 1 ? 2 : 9 + (n % 3)));
	const seen = await evaluate(env, id, { kind: "anomaly", metric: "dau", sd: 3 }, Date.now());
	assert.equal(seen.firing, true);
	assert.equal(seen.value, 2);
	assert.match(
		seen.sentence,
		/^Daily active installs fell to 2 yesterday, its lowest in 28 days \(usually 9 to 11\)\.$/,
	);
	assert.match(seen.url, new RegExp(`/#/g/${id}/explore\\?m=dau$`));
	// The day before, 11 was within the usual range of the 28 days before it.
	const before = await evaluate(env, id, { kind: "anomaly", metric: "dau", sd: 3 }, Date.now() - DAY);
	assert.equal(before.firing, false);
	assert.equal(before.value, 11);
	// A rise isn't bad news for installs: an anomaly fires only in the metric's bad direction.
	const up = await playedDaily("Anomaly up", 31, (n) => (n === 1 ? 40 : 9 + (n % 3)));
	assert.equal((await evaluate(env, up, { kind: "anomaly", metric: "dau", sd: 3 }, Date.now())).firing, false);
});

test("quiet fires when a game sent nothing for 6 hours", async () => {
	const now = Date.now();
	const silent = await newGame("Silent");
	await append(env.DB, silent, [event("q1", now - 7 * HOUR)]);
	const seen = await evaluate(env, silent, { kind: "quiet", hours: 6 }, now);
	assert.equal(seen.firing, true);
	assert.equal(seen.value, 7);
	assert.match(seen.sentence, /^No events for 7 hours: the last one arrived at \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/);
	assert.match(seen.url, new RegExp(`/#/g/${silent}/setup$`));

	const busy = await newGame("Busy");
	await append(env.DB, busy, [event("q2", now - HOUR)]);
	const fine = await evaluate(env, busy, { kind: "quiet", hours: 6 }, now);
	assert.equal(fine.firing, false);
	assert.match(fine.sentence, /^The last event arrived 1 hour ago/);

	const fresh = await newGame("Not launched");
	const none = await evaluate(env, fresh, { kind: "quiet", hours: 6 }, now);
	assert.deepEqual([none.firing, none.value], [false, null], "a game that never sent anything isn't quiet yet");
});

test("change respects the metric's good direction", async () => {
	// 10 installs the day before yesterday, 8 yesterday, each with one error: both fell by 20%.
	const id = await playedDaily("Change", 2, (n) => (n === 1 ? 8 : 10), true);
	const errors = await evaluate(env, id, { kind: "change", metric: "errors", window: "24h", pct: 10 }, Date.now());
	assert.equal(errors.firing, false, "fewer errors is good news");
	assert.equal(errors.value, -20);
	assert.equal(errors.sentence, "Errors fell 20% yesterday, to 8 from 10.");
	const dau = await evaluate(env, id, { kind: "change", metric: "dau", window: "24h", pct: 10 }, Date.now());
	assert.equal(dau.firing, true, "fewer players is bad news");
	assert.equal(dau.sentence, "Daily active installs fell 20% yesterday, to 8 from 10.");
	// The other way round, errors rose: that fires.
	const worse = await playedDaily("Change worse", 2, (n) => (n === 1 ? 12 : 10), true);
	const rose = await evaluate(env, worse, { kind: "change", metric: "errors", window: "24h", pct: 10 }, Date.now());
	assert.equal(rose.firing, true);
	assert.equal(rose.sentence, "Errors rose 20% yesterday, to 12 from 10.");
	// A smaller change than the rule asks for doesn't.
	assert.equal(
		(await evaluate(env, worse, { kind: "change", metric: "errors", window: "24h", pct: 25 }, Date.now())).firing,
		false,
	);
});

test("threshold compares the last full hour, yesterday or the last 7 days with the limit", async () => {
	const now = Date.now();
	// Five errors in the last full hour.
	const hourly = await newGame("Threshold hourly");
	const lastHour = Math.floor(now / HOUR) * HOUR - 30 * MINUTE;
	await append(
		env.DB,
		hourly,
		Array.from({ length: 5 }, (_, i) => event(`h${i}`, lastHour, { type: "error", status: "error", name: "boom" })),
	);
	const hour = await evaluate(
		env,
		hourly,
		{ kind: "threshold", metric: "errors", window: "1h", op: ">", value: 3 },
		now,
	);
	assert.deepEqual([hour.firing, hour.value], [true, 5]);
	assert.match(hour.sentence, /^Errors were 5 in the hour to \d\d:00 UTC, above 3\.$/);
	// Ten installs yesterday.
	const id = await playedDaily("Threshold daily", 1, () => 10);
	const yesterday = await evaluate(
		env,
		id,
		{ kind: "threshold", metric: "dau", window: "24h", op: "<", value: 20 },
		now,
	);
	assert.deepEqual([yesterday.firing, yesterday.value], [true, 10]);
	assert.equal(yesterday.sentence, "Daily active installs were 10 yesterday, below 20.");
	const week = await evaluate(env, id, { kind: "threshold", metric: "dau", window: "7d", op: "<", value: 1 }, now);
	assert.equal(week.firing, false);
	assert.equal(week.sentence, "Daily active installs were 1.4 a day on average over the last 7 days, not below 1.");
});

test("new and regressed errors come from the error groups", async () => {
	const id = await newGame("Errors");
	const crash = (install: string, ts: number, version = "1.0.0") =>
		event(install, ts, {
			type: "error",
			status: "error",
			name: "TypeError: <b>x</b> is undefined",
			version,
			fp: "00000000000000aa",
		});
	await append(env.DB, id, [crash("e1", noon(1)), crash("e2", noon(1))]);
	const fresh = await evaluate(env, id, { kind: "new_error" }, Date.now());
	assert.deepEqual([fresh.firing, fresh.value], [true, 1]);
	assert.equal(fresh.sentence, "1 new error yesterday: “TypeError: <b>x</b> is undefined” (2 events, 2 installs).");
	assert.match(fresh.url, new RegExp(`/#/g/${id}/errors$`));
	// Seen the day before too: no longer new.
	const old = await newGame("Old errors");
	await append(env.DB, old, [crash("e3", noon(2)), crash("e4", noon(1))]);
	assert.equal((await evaluate(env, old, { kind: "new_error" }, Date.now())).firing, false);

	assert.equal((await evaluate(env, id, { kind: "regressed_error" }, Date.now())).firing, false);
	await api(`/games/${id}/errors/00000000000000aa`, { method: "PATCH", body: { status: "resolved" } });
	// After the resolve, even within its millisecond.
	await append(env.DB, id, [crash("e5", Date.now() + 1, "1.0.1")]);
	const back = await evaluate(env, id, { kind: "regressed_error" }, Date.now());
	assert.deepEqual([back.firing, back.value], [true, 1]);
	assert.equal(back.sentence, "1 resolved error came back: “TypeError: <b>x</b> is undefined” in 1.0.1.");
});

test("experiment fires when a running experiment has an answer", async () => {
	const id = await newGame("Experiment alert");
	const body = {
		id: "pace",
		name: "Pace",
		goal: "win",
		status: "running",
		variants: [
			{ name: "control", weight: 1, values: {} },
			{ name: "fast", weight: 1, values: { speed: 3 } },
		],
	};
	assert.equal((await api(`/games/${id}/experiments`, { method: "PUT", body })).status, 200);
	const quiet = await evaluate(env, id, { kind: "experiment" }, Date.now());
	assert.equal(quiet.firing, false);
	assert.equal(quiet.sentence, "1 running experiment, none with an answer yet.");
	// fast reaches the goal six times as often: a winner.
	const events: EventRow[] = [];
	const assignments: Assignment[] = [];
	for (const [variant, goal] of [
		["control", 10],
		["fast", 60],
	] as const)
		for (let i = 0; i < 100; i++) {
			const install = `${variant}-${i}`;
			events.push(event(install, Date.now()));
			if (i < goal) events.push(event(install, Date.now(), { type: "design", name: "win", status: null }));
			assignments.push({ experiment: "pace", install_id: install, variant, day: dayOf(Date.now()) });
		}
	await append(env.DB, id, events, assignments);
	const seen = await evaluate(env, id, { kind: "experiment" }, Date.now());
	assert.deepEqual([seen.firing, seen.value], [true, 1]);
	assert.match(seen.sentence, /^Experiment “Pace” has an answer: /);
	assert.match(seen.url, new RegExp(`/#/g/${id}/tests$`));
});

test("refusals counts the batches refused since the check an hour ago", async () => {
	const id = await newGame("Refusals");
	const refuse = async (n: number) => {
		for (let i = 0; i < n; i++)
			await env.DB.prepare(
				"INSERT INTO ingest_health (project_id, day, reason, n) VALUES (?, ?, 'bad name', 1) ON CONFLICT DO UPDATE SET n = n + 1",
			)
				.bind(id, dayOf(Date.now()))
				.run();
	};
	await refuse(3);
	const now = Date.now();
	const first = await evaluate(env, id, { kind: "refusals", min: 5 }, now);
	assert.deepEqual([first.firing, first.value], [false, null], "the first check only starts counting");
	assert.match(first.sentence, /^Counting starts with this check: 3 batches were refused today so far\.$/);
	await refuse(6);
	const later = await evaluate(env, id, { kind: "refusals", min: 5 }, now + 55 * MINUTE, { memo: first.memo });
	assert.deepEqual([later.firing, later.value], [true, 6]);
	assert.match(later.sentence, /^6 batches were refused in the last 55 minutes, 5 or more\. /);
	// An hour on, the first check's count is too old to compare with: the second one is used.
	const after = await evaluate(env, id, { kind: "refusals", min: 5 }, now + 115 * MINUTE, { memo: later.memo });
	assert.deepEqual([after.firing, after.value], [false, 0]);
});

test("each kind stays within the D1 queries the alert jobs budget for it", async () => {
	const id = await playedDaily("Budget", 30, () => 3, true);
	const rules = [
		{ kind: "threshold", metric: "arpdau", window: "24h", op: ">", value: 1 },
		{ kind: "threshold", metric: "revenue", window: "1h", op: ">", value: 1 },
		{ kind: "change", metric: "arpdau", window: "7d", pct: 10 },
		{ kind: "anomaly", metric: "arppu", sd: 3 },
		{ kind: "quiet", hours: 6 },
		{ kind: "refusals", min: 1 },
		{ kind: "new_error" },
		{ kind: "regressed_error" },
		{ kind: "experiment" },
	] as const;
	await api(`/games/${id}/errors/00000000000000bb`, { method: "PATCH", body: { status: "resolved" } });
	// A running experiment, so the experiment rule judges one: its results read and the conversion of their revenue.
	const experiment = {
		id: "budget",
		name: "Budget",
		goal: null,
		status: "running",
		variants: [
			{ name: "control", weight: 1, values: {} },
			{ name: "b", weight: 1, values: { speed: 2 } },
		],
	};
	assert.equal((await api(`/games/${id}/experiments`, { method: "PUT", body: experiment })).status, 200);
	// The jobs read the reporting currency with the alerts due (src/jobs/alerts.ts): unset, or set, when revenue is
	// converted at the ECB's rates.
	for (const reporting of [null, "EUR"])
		for (const rule of rules) {
			const counted = countingQueries();
			await evaluate(counted.env, id, rule, Date.now(), { reporting });
			const allowed = evaluationQueries(rule);
			assert.ok(
				counted.count() <= allowed,
				`${rule.kind} (${reporting}): ${counted.count()} queries, ${allowed} budgeted`,
			);
		}
});

// --- what an alert may be

test("checkAlertRule takes only what each kind needs, with numbers in range", () => {
	assert.deepEqual(checkAlertRule({ kind: "anomaly", metric: "d1", extra: 1 }), {
		kind: "anomaly",
		metric: "d1",
		sd: 3,
	});
	assert.deepEqual(checkAlertRule({ kind: "quiet", hours: 6 }), { kind: "quiet", hours: 6 });
	const refused: [unknown, RegExp][] = [
		[null, /rule/],
		[{ kind: "bogus" }, /kind/],
		[{ kind: "threshold", metric: "nope", window: "24h", op: ">", value: 1 }, /Unknown metric/],
		[{ kind: "threshold", metric: "retention_curve", window: "24h", op: ">", value: 1 }, /can't be watched/],
		[{ kind: "threshold", metric: "event_count", window: "24h", op: ">", value: 1 }, /can't be watched/],
		[{ kind: "threshold", metric: "d1", window: "1h", op: ">", value: 1 }, /by the hour/],
		[{ kind: "threshold", metric: "dau", window: "2h", op: ">", value: 1 }, /window/],
		[{ kind: "threshold", metric: "dau", window: "24h", op: "=", value: 1 }, /op/],
		[{ kind: "threshold", metric: "dau", window: "24h", op: ">", value: "1" }, /value/],
		[{ kind: "threshold", metric: "dau", window: "24h", op: ">", value: Number.NaN }, /value/],
		[{ kind: "change", metric: "dau", window: "24h", pct: 0 }, /pct/],
		[{ kind: "anomaly", metric: "dau", sd: 11 }, /sd/],
		[{ kind: "quiet", hours: 0.5 }, /hours/],
		[{ kind: "refusals", min: -1 }, /min/],
		[{ kind: "anomaly", metric: "dau", segment: "bad id!" }, /segment/],
	];
	for (const [rule, message] of refused)
		assert.throws(
			() => checkAlertRule(rule),
			(e: Error & { status?: number }) => e.status === 400 && message.test(e.message),
			JSON.stringify(rule),
		);
});

type Listed = {
	alerts: {
		id: string;
		name: string;
		rule: { kind: string };
		channels: string[];
		state: string;
		muted_until: number | null;
		last_sentence: string | null;
	}[];
	channels: { id: string; name: string; kind: string }[];
};
type Seen = { firing: boolean; value: number | null; sentence: string };

// A webhook channel, as Settings adds it.
async function hook(name: string, target = "https://hooks.example.com/maywind") {
	const made = await api<{ id: string }>("/channels", { method: "POST", body: { name, kind: "webhook", target } });
	assert.equal(made.status, 201);
	return made.body.id;
}

test("alerts are added, listed, changed, checked, muted and deleted through the API", async () => {
	const id = await newGame("Routes");
	const ch = await hook("Routes hook");
	const bad = async (body: unknown, message: RegExp, status = 400) => {
		const r = await api<Refusal>(`/games/${id}/alerts`, { method: "POST", body });
		assert.equal(r.status, status, JSON.stringify(body));
		assert.match(r.body.error, message);
	};
	const quiet = { kind: "quiet", hours: 6 };
	await bad({ name: "x", rule: { kind: "threshold", metric: "nope", window: "24h", op: ">", value: 1 } }, /metric/);
	await bad({ name: "x", rule: quiet, channels: ["ch_nope"] }, /No channel ch_nope/);
	await bad({ name: "x", rule: quiet, channels: [ch, ch] }, /channels/);
	await bad({ name: "x", rule: quiet, channels: ["a", "b", "c", "d"] }, /at most 3/);
	await bad({ name: "x", rule: { kind: "anomaly", metric: "dau", segment: "nope" } }, /No saved segment "nope"/);
	await bad({ name: "", rule: quiet }, /name/);
	await bad([1], /JSON object/);

	const made = await api<{ id: string }>(`/games/${id}/alerts`, {
		method: "POST",
		body: { name: "Gone quiet", rule: quiet, channels: [ch] },
	});
	assert.equal(made.status, 201);
	const alert = made.body.id;
	const listed = await api<Listed>(`/games/${id}/alerts`);
	assert.deepEqual(
		listed.body.alerts.map((a) => [a.id, a.name, a.rule.kind, a.channels, a.state]),
		[[alert, "Gone quiet", "quiet", [ch], "ok"]],
	);
	assert.ok(listed.body.channels.some((c) => c.id === ch && c.name === "Routes hook" && c.kind === "webhook"));
	assert.ok(!JSON.stringify(listed.body).includes("hooks.example.com"), "no channel's address is listed");

	const changed = await api(`/games/${id}/alerts/${alert}`, {
		method: "PUT",
		body: { name: "Very quiet", rule: { kind: "quiet", hours: 12 }, channels: [] },
	});
	assert.equal(changed.status, 200);
	const check = await api<Seen>(`/games/${id}/alerts/${alert}/check`, { method: "POST" });
	assert.equal(check.status, 200);
	assert.deepEqual([check.body.firing, check.body.sentence], [false, "The game hasn't sent any events yet."]);

	assert.equal((await api(`/games/${id}/alerts/${alert}/mute`, { method: "POST", body: { hours: 24 } })).status, 200);
	const muted = (await api<Listed>(`/games/${id}/alerts`)).body.alerts[0];
	assert.ok((muted.muted_until ?? 0) > Date.now() + 23 * HOUR);
	await api(`/games/${id}/alerts/${alert}/mute`, { method: "POST", body: { hours: 0 } });
	assert.equal((await api<Listed>(`/games/${id}/alerts`)).body.alerts[0].muted_until, null);
	assert.equal((await api(`/games/${id}/alerts/${alert}/mute`, { method: "POST", body: { hours: 1000 } })).status, 400);

	const audited = await env.DB.prepare(
		"SELECT action, target FROM audit WHERE game = ? AND action LIKE 'alert.%' ORDER BY id",
	)
		.bind(id)
		.all<{ action: string; target: string }>();
	assert.deepEqual(
		audited.results.map((r) => [r.action, r.target]),
		[
			["alert.create", alert],
			["alert.update", alert],
			["alert.check", alert],
			["alert.mute", alert],
			["alert.mute", alert],
		],
	);
	assert.equal((await api(`/games/${id}/alerts/${alert}`, { method: "DELETE" })).status, 200);
	assert.equal((await api(`/games/${id}/alerts/${alert}`, { method: "DELETE" })).status, 404);
	assert.equal((await api(`/games/${id}/alerts/${alert}/check`, { method: "POST" })).status, 404);
	// Another game's alert is not this game's to change.
	const other = await newGame("Other routes");
	const theirs = (
		await api<{ id: string }>(`/games/${other}/alerts`, { method: "POST", body: { name: "x", rule: quiet } })
	).body.id;
	assert.equal((await api(`/games/${id}/alerts/${theirs}`, { method: "DELETE" })).status, 404);
	await api(`/games/${other}`, { method: "DELETE", body: { confirm: "Other routes" } });
});

test(`a game has at most ${MAX_FAST_ALERTS} alerts checked every 5 minutes`, async () => {
	const id = await newGame("Many fast");
	const add = (rule: unknown) =>
		api<{ id: string } & Refusal>(`/games/${id}/alerts`, { method: "POST", body: { name: "f", rule } });
	const quiet = { kind: "quiet", hours: 6 };
	for (let i = 0; i < MAX_FAST_ALERTS; i++) assert.equal((await add(quiet)).status, 201);
	const refused = await add({ kind: "refusals", min: 5 });
	const message = `A game has at most ${MAX_FAST_ALERTS} alerts checked every 5 minutes (quiet, refusals, thresholds over 1h). Delete one, or watch a 24h or 7d window, which is checked daily.`;
	assert.deepEqual([refused.status, refused.body.error], [409, message]);
	// A daily one still fits, but can't be changed into a sixth fast one.
	const daily = await add({ kind: "new_error" });
	assert.equal(daily.status, 201);
	const changed = await api<Refusal>(`/games/${id}/alerts/${daily.body.id}`, {
		method: "PUT",
		body: { name: "f", rule: quiet },
	});
	assert.deepEqual([changed.status, changed.body.error], [409, message]);
	// A fast one stays fast when edited; a missing one is still 404.
	const fast = (await oneRow<{ id: string }>("SELECT id FROM alerts WHERE project_id = ? AND cadence = 'fast'", id)).id;
	assert.equal(
		(
			await api(`/games/${id}/alerts/${fast}`, {
				method: "PUT",
				body: { name: "g", rule: { kind: "quiet", hours: 3 } },
			})
		).status,
		200,
	);
	assert.equal(
		(await api(`/games/${id}/alerts/al_nope`, { method: "PUT", body: { name: "g", rule: quiet } })).status,
		404,
	);
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Many fast" } });
});

test(`a game has at most ${MAX_ALERTS} alerts`, async () => {
	const id = await newGame("Many alerts");
	for (let i = 0; i < MAX_ALERTS; i++)
		await env.DB.prepare(
			"INSERT INTO alerts (project_id, id, name, rule, channels, cadence, origin, created_by, created_at) VALUES (?, ?, 'a', '{\"kind\":\"new_error\"}', '[]', 'daily', '', 'test', 0)",
		)
			.bind(id, `al_many${i}`)
			.run();
	const refused = await api<Refusal>(`/games/${id}/alerts`, {
		method: "POST",
		body: { name: "One more", rule: { kind: "new_error" } },
	});
	assert.deepEqual(
		[refused.status, refused.body.error],
		[409, `A game has at most ${MAX_ALERTS} alerts. Delete one to add another.`],
	);
	// Erasing the game erases its alerts.
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Many alerts" } });
	assert.equal((await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM alerts WHERE project_id = ?", id)).n, 0);
});

// --- the jobs

// What fetch was asked to post, while every address answers 200.
function posted(t: TestContext) {
	const calls: { url: string; event: string; body: string }[] = [];
	const fake = mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const headers = new Headers(init.headers);
		calls.push({
			url,
			event: headers.get("x-maywind-event") ?? "",
			body: typeof init.body === "string" ? init.body : "",
		});
		return new Response("ok");
	});
	t.after(() => fake.mock.restore());
	return calls;
}
// Deletes the game when the test ends, and its alerts with it, so the next test's job run sees only its own.
async function scratchGame(t: TestContext, name: string) {
	const id = await newGame(name);
	t.after(async () => {
		await api(`/games/${id}`, { method: "DELETE", body: { confirm: name } });
	});
	return id;
}
/** Takes the other tests' fast alerts out of the queue until this test ends, so a run checks only the alerts this test
 *  makes. A new alert waits behind those checked before it was made, so leftovers would otherwise take the runs. */
async function onlyNewFastAlertsDue(t: TestContext) {
	const saved = (
		await env.DB.prepare("SELECT project_id, id, last_checked FROM alerts WHERE cadence = 'fast'").all<{
			project_id: string;
			id: string;
			last_checked: number | null;
		}>()
	).results;
	await env.DB.prepare("UPDATE alerts SET last_checked = ? WHERE cadence = 'fast'")
		.bind(Date.now() + 1000 * DAY)
		.run();
	t.after(async () => {
		for (const r of saved)
			await env.DB.prepare("UPDATE alerts SET last_checked = ? WHERE project_id = ? AND id = ?")
				.bind(r.last_checked, r.project_id, r.id)
				.run();
	});
}
const alertRow = (game: string, id: string) =>
	oneRow<{ state: string; last_notified: number | null; last_checked: number | null; since: number | null }>(
		"SELECT state, last_notified, last_checked, since FROM alerts WHERE project_id = ? AND id = ?",
		game,
		id,
	);

test("a firing alert notifies once, reminds every 24 hours and says once when it is back to normal", async (t) => {
	const calls = posted(t);
	const now = Math.floor(Date.now() / (5 * MINUTE)) * 5 * MINUTE;
	const id = await scratchGame(t, "Flapping");
	await append(env.DB, id, [event("f1", now - 7 * HOUR)]);
	const ch = await hook("Flapping hook", "https://hooks.example.com/flapping");
	const alert = (
		await api<{ id: string }>(`/games/${id}/alerts`, {
			method: "POST",
			body: { name: "Gone quiet", rule: { kind: "quiet", hours: 6 }, channels: [ch] },
		})
	).body.id;
	const tick = async (at: number) => {
		const [ran] = await runDue(env, at, "alerts-fast");
		assert.ok(ran.ok, ran.outcome);
		return calls.splice(0).map((c) => c.event);
	};
	assert.deepEqual(await tick(now), ["alert.firing"]);
	const fired = await alertRow(id, alert);
	assert.deepEqual([fired.state, fired.last_notified, fired.since], ["firing", now, now]);
	assert.deepEqual(await tick(now), [], "checked once a period");
	for (let at = now + 5 * MINUTE; at < now + 2 * HOUR; at += 5 * MINUTE) assert.deepEqual(await tick(at), []);
	assert.deepEqual(await tick(now + DAY), ["alert.reminder"]);
	assert.deepEqual(await tick(now + DAY + 5 * MINUTE), []);
	await append(env.DB, id, [event("f1", now + DAY + 6 * MINUTE)]);
	assert.deepEqual(await tick(now + DAY + 10 * MINUTE), ["alert.resolved"]);
	assert.deepEqual(await tick(now + DAY + 15 * MINUTE), []);
	const back = await alertRow(id, alert);
	assert.deepEqual([back.state, back.since], ["ok", null]);
});

// The bindings with a D1 whose batches fail once fetch has posted anything: the deliveries went out, and recording
// their outcomes fails.
function failingAfterSend(calls: unknown[]): Env {
	const DB = new Proxy(env.DB, {
		get(target, key) {
			if (key === "batch")
				return (statements: D1PreparedStatement[]) =>
					calls.length ? Promise.reject(new Error("D1 is down")) : target.batch(statements);
			const value: unknown = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return { ...env, DB };
}

test("an alert claims its news before it sends: a failed write of the outcomes never sends it twice", async (t) => {
	const calls = posted(t);
	const now = Math.floor(Date.now() / (5 * MINUTE)) * 5 * MINUTE;
	const id = await scratchGame(t, "Claimed");
	await append(env.DB, id, [event("c1", now - 7 * HOUR)]);
	const ch = await hook("Claimed hook", "https://hooks.example.com/claimed");
	const alert = (
		await api<{ id: string }>(`/games/${id}/alerts`, {
			method: "POST",
			body: { name: "Gone quiet", rule: { kind: "quiet", hours: 6 }, channels: [ch] },
		})
	).body.id;
	await runDue(failingAfterSend(calls), now, "alerts-fast");
	assert.deepEqual(
		calls.map((c) => c.event),
		["alert.firing"],
	);
	const row = await alertRow(id, alert);
	assert.deepEqual([row.state, row.last_notified, row.last_checked], ["firing", now, now], "claimed before sending");
	// The next check finds the news already told.
	await runDue(env, now + 5 * MINUTE, "alerts-fast");
	assert.equal(calls.length, 1, calls.map((c) => c.event).join());
});

test("an alert checks its maker when it runs: one who lost access gets nothing checked or sent, and the alert says why", async (t) => {
	const calls = posted(t);
	const now = Math.floor(Date.now() / (5 * MINUTE)) * 5 * MINUTE;
	const id = await scratchGame(t, "Maker gone");
	await append(env.DB, id, [event("g1", now - 7 * HOUR)]);
	const ch = await hook("Maker hook", "https://hooks.example.com/maker");
	await env.DB.prepare(
		"INSERT INTO users (id, email, name, role, games, created_at) VALUES ('al-maker', 'al-maker@example.test', 'Mia', 'editor', ?, 0)",
	)
		.bind(JSON.stringify([id]))
		.run();
	t.after(async () => {
		await env.DB.prepare("DELETE FROM users WHERE id = 'al-maker'").run();
	});
	// Set up by Mia, as her signed-in request would store it.
	const alert = (
		await api<{ id: string }>(`/games/${id}/alerts`, {
			method: "POST",
			body: { name: "Gone quiet", rule: { kind: "quiet", hours: 6 }, channels: [ch] },
		})
	).body.id;
	await env.DB.prepare("UPDATE alerts SET created_by = 'user:al-maker' WHERE id = ?").bind(alert).run();
	const sentence = async () =>
		(await oneRow<{ last_sentence: string | null }>("SELECT last_sentence FROM alerts WHERE id = ?", alert))
			.last_sentence;
	// Mia moved off the game: not checked, nothing sent, and the alert says why.
	await env.DB.prepare("UPDATE users SET games = '[]' WHERE id = 'al-maker'").run();
	await runDue(env, now, "alerts-fast");
	assert.equal(calls.length, 0);
	assert.equal(
		await sentence(),
		"Not checked: Mia, who set this alert up, can no longer analyse this game. Edit the alert to make it yours, or delete it.",
	);
	assert.equal((await alertRow(id, alert)).state, "ok", "not evaluated");
	// Disabled: the same.
	await env.DB.prepare("UPDATE users SET games = ?, disabled_at = 1 WHERE id = 'al-maker'")
		.bind(JSON.stringify([id]))
		.run();
	await runDue(env, now + 5 * MINUTE, "alerts-fast");
	assert.equal(calls.length, 0);
	assert.match((await sentence()) ?? "", /^Not checked: whoever set this alert up was removed or disabled\./);
	// Back with access: checked and told.
	await env.DB.prepare("UPDATE users SET disabled_at = NULL WHERE id = 'al-maker'").run();
	await runDue(env, now + 10 * MINUTE, "alerts-fast");
	assert.deepEqual(
		calls.map((c) => c.event),
		["alert.firing"],
	);
	// The admin token's alert runs only while the deployment has an admin token.
	await env.DB.prepare("UPDATE alerts SET created_by = 'admin_token', state = 'ok', last_notified = NULL WHERE id = ?")
		.bind(alert)
		.run();
	await runDue({ ...env, ADMIN_TOKEN: "" }, now + 15 * MINUTE, "alerts-fast");
	assert.equal(calls.length, 1);
	assert.match((await sentence()) ?? "", /^Not checked: whoever set this alert up was removed or disabled\./);
});

test("alerts are set up by a member or the admin token, never by an API token", async () => {
	const id = await newGame("Token alerts");
	const secret = "mw_alert-token_secret";
	const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))).toString("hex");
	await env.DB.prepare(
		"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES ('alert-token', ?, 'n', 'admin', '*', 1, 0)",
	)
		.bind(hash)
		.run();
	const refused = await api<Refusal>(`/games/${id}/alerts`, {
		method: "POST",
		token: secret,
		body: { name: "By token", rule: { kind: "quiet", hours: 6 } },
	});
	assert.deepEqual(
		[refused.status, refused.body.error],
		[403, "Set up alerts while signed in: an alert reads what the member who set it up can see."],
	);
	const made = await api<{ id: string }>(`/games/${id}/alerts`, {
		method: "POST",
		body: { name: "By the admin token", rule: { kind: "quiet", hours: 6 } },
	});
	assert.equal(
		(await oneRow<{ created_by: string }>("SELECT created_by FROM alerts WHERE id = ?", made.body.id)).created_by,
		"admin_token",
	);
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Token alerts" } });
});

test("muted alerts evaluate but don't notify", async (t) => {
	const calls = posted(t);
	const now = Math.floor(Date.now() / (5 * MINUTE)) * 5 * MINUTE;
	const id = await scratchGame(t, "Muted");
	await append(env.DB, id, [event("m1", now - 7 * HOUR)]);
	const ch = await hook("Muted hook", "https://hooks.example.com/muted");
	const alert = (
		await api<{ id: string }>(`/games/${id}/alerts`, {
			method: "POST",
			body: { name: "Gone quiet", rule: { kind: "quiet", hours: 6 }, channels: [ch] },
		})
	).body.id;
	await api(`/games/${id}/alerts/${alert}/mute`, { method: "POST", body: { hours: 24 } });
	await runDue(env, now, "alerts-fast");
	const row = await alertRow(id, alert);
	assert.deepEqual([row.state, row.last_checked, row.last_notified], ["firing", now, null], "checked, not told");
	assert.equal(calls.length, 0, "no one told");
	// Unmuted while it still fires: the next check says so.
	await api(`/games/${id}/alerts/${alert}/mute`, { method: "POST", body: { hours: 0 } });
	await runDue(env, now + 5 * MINUTE, "alerts-fast");
	assert.deepEqual(
		calls.map((c) => [c.url, c.event]),
		[["https://hooks.example.com/muted", "alert.reminder"]],
	);
	const sent = JSON.parse(calls[0].body) as { text: string; url: string; game: string };
	assert.match(sent.text, /^No events for 7 hours/);
	assert.equal(sent.game, id);
});

test("an alert that got better while muted says Back to normal once the mute ends, if its firing was told", async (t) => {
	const calls = posted(t);
	// The next tick, after the alerts are made: a new alert waits behind those checked before it was made.
	const now = Math.ceil(Date.now() / (5 * MINUTE)) * 5 * MINUTE;
	await onlyNewFastAlertsDue(t);
	const id = await scratchGame(t, "Quiet then muted");
	await append(env.DB, id, [event("r1", now - 7 * HOUR)]);
	const ch = await hook("Resolve hook", "https://hooks.example.com/resolve");
	const made = async (name: string) =>
		(
			await api<{ id: string }>(`/games/${id}/alerts`, {
				method: "POST",
				body: { name, rule: { kind: "quiet", hours: 6 }, channels: [ch] },
			})
		).body.id;
	const told = await made("Told");
	const silent = await made("Never told");
	const mute = (alert: string, hours: number) =>
		api(`/games/${id}/alerts/${alert}/mute`, { method: "POST", body: { hours } });
	// A run checks one of these at a time (its budget): two ticks check both.
	const ticks = async (from: number) => {
		await runDue(env, from, "alerts-fast");
		await runDue(env, from + 5 * MINUTE, "alerts-fast");
		return calls.splice(0).map((c) => c.event);
	};
	// "Never told" is muted before it fires: nobody hears of the firing.
	await mute(silent, 24);
	assert.deepEqual(await ticks(now), ["alert.firing"]);
	assert.deepEqual([(await alertRow(id, told)).state, (await alertRow(id, silent)).state], ["firing", "firing"]);
	// Both muted, and the game sends again: both are back to normal, and nobody is told yet.
	await mute(told, 24);
	await append(env.DB, id, [event("r1", now + 11 * MINUTE)]);
	assert.deepEqual(await ticks(now + 15 * MINUTE), []);
	assert.deepEqual([(await alertRow(id, told)).state, (await alertRow(id, silent)).state], ["ok", "ok"]);
	// The mutes end: the one whose firing was told says it is over; the other has nothing to take back.
	await mute(told, 0);
	await mute(silent, 0);
	assert.deepEqual(await ticks(now + 25 * MINUTE), ["alert.resolved"]);
	assert.deepEqual(await ticks(now + 35 * MINUTE), [], "said once");
});

test("alerts-daily stays due with more when more alerts are due than fit a run", async (t) => {
	const id = await scratchGame(t, "Daily many");
	const at = Date.now();
	for (let i = 0; i < 8; i++)
		await api(`/games/${id}/alerts`, { method: "POST", body: { name: `n${i}`, rule: { kind: "new_error" } } });
	const due = () =>
		oneRow<{ n: number }>(
			"SELECT COUNT(*) AS n FROM alerts WHERE project_id = ? AND (last_checked IS NULL OR last_checked < ?)",
			id,
			at,
		);
	const lastRun = async () =>
		(
			await env.DB.prepare("SELECT last_run FROM job_runs WHERE name = 'alerts-daily'").first<{
				last_run: number | null;
			}>()
		)?.last_run ?? null;
	const before = await lastRun();
	const [first] = await runDue(env, at, "alerts-daily");
	assert.ok(first.ok, first.outcome);
	assert.match(first.outcome, /more due/);
	assert.ok((await due()).n > 0 && (await due()).n < 8, "some checked, some left");
	assert.equal(await lastRun(), before, "the job stays due");
	for (let run = 0; run < 8 && (await due()).n > 0; run++) await runDue(env, at, "alerts-daily");
	assert.equal((await due()).n, 0);
	await runDue(env, at, "alerts-daily");
	assert.equal(await lastRun(), at, "done for the day once none is left");
});

test("changing or re-creating an alert never moves it ahead of another game's alert waiting to be checked", async (t) => {
	// One fast alert fits a run, so the two games' alerts take turns. A's editor changes A's rule before every run, or
	// deletes and re-creates it; B's alert must still be checked every other run.
	const at = Math.floor(Date.now() / (5 * MINUTE)) * 5 * MINUTE + 30 * DAY;
	await onlyNewFastAlertsDue(t);
	mock.timers.enable({ apis: ["Date"], now: at - 20 * MINUTE });
	t.after(() => mock.timers.reset());
	const a = await scratchGame(t, "Churner");
	const b = await scratchGame(t, "Waiting");
	const make = async (game: string, hours: number) =>
		(
			await api<{ id: string }>(`/games/${game}/alerts`, {
				method: "POST",
				body: { name: "Quiet", rule: { kind: "quiet", hours } },
			})
		).body.id;
	// A minute apart: made at the same time, their random ids would decide which is checked first.
	let aAlert = await make(a, 1);
	mock.timers.setTime(at - 19 * MINUTE);
	const bAlert = await make(b, 6);
	const tick = async (time: number) => {
		mock.timers.setTime(time);
		const [ran] = await runDue(env, time, "alerts-fast");
		assert.ok(ran.ok, ran.outcome);
	};
	await tick(at - 15 * MINUTE);
	await tick(at - 10 * MINUTE);
	let bChecked = 0;
	for (let run = 0; run < 8; run++) {
		const time = at + run * 5 * MINUTE;
		mock.timers.setTime(time - MINUTE);
		if (run % 2) {
			await api(`/games/${a}/alerts/${aAlert}`, { method: "DELETE" });
			aAlert = await make(a, 1 + (run % 3));
		} else
			await api(`/games/${a}/alerts/${aAlert}`, {
				method: "PUT",
				body: { name: "Quiet", rule: { kind: "quiet", hours: 2 + (run % 4) } },
			});
		await tick(time);
		if ((await alertRow(b, bAlert)).last_checked === time) bChecked++;
	}
	assert.equal(bChecked, 4, "B's alert is checked every other run");
});

test("an alert switched to a new cadence goes to the back of that queue, not to its old place in the other", async (t) => {
	const game = await scratchGame(t, "Switcher");
	const daily = { kind: "threshold", metric: "dau", window: "24h", op: "<", value: 1 };
	const { id } = (
		await api<{ id: string }>(`/games/${game}/alerts`, { method: "POST", body: { name: "D", rule: daily } })
	).body;
	// Checked daily, long ago: in the fast queue that age would put it ahead of every game's fast alerts.
	await env.DB.prepare("UPDATE alerts SET last_checked = ? WHERE project_id = ? AND id = ?").bind(1, game, id).run();
	const before = Date.now();
	await api(`/games/${game}/alerts/${id}`, { method: "PUT", body: { name: "D", rule: { kind: "quiet", hours: 1 } } });
	assert.ok(((await alertRow(game, id)).last_checked ?? 0) >= before, "a fresh place at the back of the fast queue");
	// A change that keeps the cadence keeps the place.
	await env.DB.prepare("UPDATE alerts SET last_checked = ? WHERE project_id = ? AND id = ?").bind(7, game, id).run();
	await api(`/games/${game}/alerts/${id}`, { method: "PUT", body: { name: "D", rule: { kind: "quiet", hours: 2 } } });
	assert.equal((await alertRow(game, id)).last_checked, 7);
});

test("an alert whose channel was deleted is checked and skips the missing channel", async (t) => {
	const calls = posted(t);
	const now = Math.floor(Date.now() / (5 * MINUTE)) * 5 * MINUTE;
	const id = await scratchGame(t, "Lost channel");
	await append(env.DB, id, [event("l1", now - 7 * HOUR)]);
	const kept = await hook("Kept hook", "https://hooks.example.com/kept");
	const gone = await hook("Gone hook", "https://hooks.example.com/gone");
	await api(`/games/${id}/alerts`, {
		method: "POST",
		body: { name: "Gone quiet", rule: { kind: "quiet", hours: 6 }, channels: [gone, kept] },
	});
	await api(`/channels/${gone}`, { method: "DELETE" });
	await runDue(env, now, "alerts-fast");
	assert.deepEqual(
		calls.map((c) => c.url),
		["https://hooks.example.com/kept"],
	);
});

test("an email channel gets the alert from the From address", async (t) => {
	posted(t);
	const sent: (EmailMessage | EmailMessageBuilder)[] = [];
	const EMAIL: SendEmail = {
		send: async (m) => {
			sent.push(m);
			return { messageId: "m" };
		},
	};
	Object.assign(env, { EMAIL });
	await putSetting(env.DB, "mail:from", "alerts@game.example");
	t.after(async () => {
		Reflect.deleteProperty(env, "EMAIL");
		await putSetting(env.DB, "mail:from", null);
	});
	const now = Math.floor(Date.now() / (5 * MINUTE)) * 5 * MINUTE;
	const id = await scratchGame(t, "Mailed");
	await append(env.DB, id, [event("e1", now - 7 * HOUR)]);
	const ch = (
		await api<{ id: string }>("/channels", {
			method: "POST",
			body: { name: "Ops mail", kind: "email", target: "ops@example.com" },
		})
	).body.id;
	await api(`/games/${id}/alerts`, {
		method: "POST",
		body: { name: "Gone quiet", rule: { kind: "quiet", hours: 6 }, channels: [ch] },
	});
	await runDue(env, now, "alerts-fast");
	assert.equal(sent.length, 1);
	const mail = sent[0] as EmailMessageBuilder;
	assert.equal(mail.from, "alerts@game.example");
	assert.equal(mail.subject, "Gone quiet (Mailed)");
	assert.match(String(mail.text), /No events for 7 hours/);
});
