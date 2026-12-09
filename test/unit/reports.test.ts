// Scheduled reports (src/reports.ts, src/jobs/reports.ts): a game's or the whole portfolio's headline figures, findings,
// experiments and errors, sent on a schedule to up to 3 channels as the member who set the report up could see them.
// The games here are built from real events, so the numbers are the ones the Overview shows.

import assert from "node:assert/strict";
import { mock, type TestContext, test } from "node:test";
import { PRESETS } from "../../admin/src/presets.ts";
import { type Assignment, append, type EventRow } from "../../src/db.ts";
import { JOBS, runDue } from "../../src/jobs.ts";
import {
	BUILT_IN_DASHBOARDS,
	MAX_REPORTS,
	MAX_SCOPE_REPORTS,
	PORTFOLIO_GAMES,
	REPORT_QUERIES,
	type ReportContent,
	renderReport,
	type Schedule,
	slotStart,
	sparkline,
} from "../../src/reports.ts";
import type { Principal } from "../../src/roles.ts";
import { api, type Created, countingQueries, env, oneRow, type Refusal, useWorker } from "../worker.ts";

useWorker();

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ORIGIN = "https://admin.example.com";
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const midnight = Date.parse(dayOf(Date.now()));
// Noon of the day `n` days before today.
const noon = (n: number) => midnight - n * DAY + 12 * HOUR;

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
async function playedDaily(name: string, days: number, perDay: (n: number) => number) {
	const id = await newGame(name);
	const events: EventRow[] = [];
	for (let n = 1; n <= days; n++) for (let i = 0; i < perDay(n); i++) events.push(event(`d${n}-i${i}`, noon(n)));
	await append(env.DB, id, events);
	return id;
}

const ADMIN: Principal = { kind: "admin_token", id: null, name: "Admin token", role: "owner", games: "*", write: true };
const by = { name: "Ada Admin", principal: ADMIN };
const ALL: ReportContent = { summary: true, findings: true, experiments: true, errors: true };
const WEEKLY: Schedule = { every: "week", hour: 8, weekday: 1 };

// What fetch was asked to post, while every address answers 200.
function posted(t: TestContext) {
	const calls: { url: string; event: string; body: string }[] = [];
	const fake = mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		calls.push({
			url,
			event: new Headers(init.headers).get("x-maywind-event") ?? "",
			body: typeof init.body === "string" ? init.body : "",
		});
		return new Response("ok");
	});
	t.after(() => fake.mock.restore());
	return calls;
}
const hook = async (name: string, target: string) =>
	(await api<{ id: string }>("/channels", { method: "POST", body: { name, kind: "webhook", target } })).body.id;
// Starts each test's job runs from no reports, so only its own are due.
const noReports = () => env.DB.prepare("DELETE FROM reports").run();

type Report = {
	id: string;
	project_id: string | null;
	name: string;
	schedule: Schedule;
	content: ReportContent;
	channels: string[];
	last_sent: number | null;
	last_error: string | null;
	created_by: string;
};
type Preview = { subject: string; html: string; text: string };

// --- what a report says

test("weekly report renders headline numbers and findings for the past 7 days", async () => {
	// 2 players a day the week before last, 3 a day last week: players are up 50%.
	const id = await playedDaily("Weekly", 14, (n) => (n <= 7 ? 3 : 2));
	const now = Date.now();
	const msg = await renderReport(
		env,
		{ project_id: id, name: "Monday numbers", schedule: WEEKLY, content: ALL, by },
		now,
		ORIGIN,
	);
	const from = dayOf(noon(7));
	const to = dayOf(noon(1));
	assert.equal(msg.subject, `Monday numbers: Weekly, ${from} to ${to}`);
	assert.equal(msg.event, "report.sent");
	assert.equal(msg.game, id);
	assert.equal(msg.url, `${ORIGIN}/#/g/${id}/overview`);
	assert.match(msg.text, new RegExp(`^Monday numbers\\nWeekly · ${from} to ${to}, against the 7 days before\\.`));
	assert.match(msg.text, /\nDaily active installs: 3 \(\+50%\) ▄▄▄▄▄▄▄\n/);
	assert.match(msg.text, /\nNew installs: 21 \(\+50%\) /);
	assert.match(msg.text, /\n- Players are up 50%: 21 active installs, against 14 in the period before\.\n/);
	assert.match(msg.text, /\nSet up by Ada Admin\. To change or stop this report, open Reports in Maywind: /);
	const html = msg.html ?? "";
	assert.match(html, /^<!doctype html>/);
	assert.match(html, /<td[^>]*>Daily active installs<\/td><td[^>]*>3<\/td><td[^>]*>\+50%<\/td>/);
	assert.match(html, /Players are up 50%/);
	assert.match(html, new RegExp(`href="${ORIGIN}/#/g/${id}/reports"`));
	// No experiments or errors in this game: their sections say so.
	assert.match(msg.text, /\nExperiments\nNo experiment is running\.\n/);
	assert.match(msg.text, /\nErrors\nNo new errors, and no resolved error came back\.\n/);
	// Content left out is left out.
	const short = await renderReport(
		env,
		{
			project_id: id,
			name: "Short",
			schedule: WEEKLY,
			content: { summary: true, findings: false, experiments: false, errors: false },
			by,
		},
		now,
		ORIGIN,
	);
	assert.doesNotMatch(short.text, /Findings|Experiments|Errors/);
	// A daily report covers yesterday against the day before.
	const daily = await renderReport(
		env,
		{ project_id: id, name: "Daily", schedule: { every: "day", hour: 6 }, content: ALL, by },
		now,
		ORIGIN,
	);
	assert.match(daily.text, new RegExp(`· ${to} to ${to}, against the day before\\.`));
});

test("game text in a report is escaped", async () => {
	const id = await newGame(`<b>Evil</b> & "co"`);
	await append(env.DB, id, [
		event("x1", noon(1), {
			type: "error",
			status: "error",
			name: "<script>alert(1)</script>",
			fp: "00000000000000cc",
		}),
	]);
	const msg = await renderReport(
		env,
		{ project_id: id, name: "<img src=x onerror=alert(2)>", schedule: WEEKLY, content: ALL, by },
		Date.now(),
		ORIGIN,
	);
	const html = msg.html ?? "";
	assert.ok(!/<script|<img|<b>/i.test(html), html);
	assert.match(html, /&lt;b&gt;Evil&lt;\/b&gt; &amp; &quot;co&quot;/);
	assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
	assert.match(html, /&lt;img src=x onerror=alert\(2\)&gt;/);
	// The text stays plain: each channel escapes it for its own markup (src/notify.ts).
	assert.match(msg.text, /New: “<script>alert\(1\)<\/script>” \(1 event, 1 install\)/);
});

test("a portfolio report skips erased games", async () => {
	const kept = await playedDaily("Portfolio kept", 7, () => 2);
	const gone = await playedDaily("Portfolio gone", 7, () => 4);
	const render = () =>
		renderReport(
			env,
			{ project_id: null, name: "All games", schedule: WEEKLY, content: { ...ALL, findings: false }, by },
			Date.now(),
			ORIGIN,
		);
	const before = await render();
	assert.match(before.text, /\n- Portfolio kept: 2 daily active installs/);
	assert.match(before.text, /\n- Portfolio gone: 4 daily active installs/);
	assert.equal(before.game, null);
	assert.equal(before.url, `${ORIGIN}/#/`);
	// A game report of the game goes with it.
	const report = await api<{ id: string }>(`/games/${gone}/reports`, {
		method: "POST",
		body: { name: "Gone's", schedule: WEEKLY, content: ALL },
	});
	assert.equal(report.status, 201);
	await api(`/games/${gone}`, { method: "DELETE", body: { confirm: "Portfolio gone" } });
	const after = await render();
	assert.match(after.text, /Portfolio kept/);
	assert.doesNotMatch(after.text, /Portfolio gone/);
	assert.doesNotMatch(after.html ?? "", /Portfolio gone/);
	assert.equal((await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM reports WHERE id = ?", report.body.id)).n, 0);
	await api(`/games/${kept}`, { method: "DELETE", body: { confirm: "Portfolio kept" } });
});

test("a portfolio report covers only the games its maker sees, and names how many more it couldn't fit", async () => {
	const ids: string[] = [];
	for (let i = 0; i <= PORTFOLIO_GAMES; i++) ids.push(await newGame(`Many ${String(i).padStart(2, "0")}`));
	const games = (await env.DB.prepare("SELECT COUNT(*) AS n FROM projects").first<{ n: number }>())?.n ?? 0;
	const counted = countingQueries();
	const all = await renderReport(
		counted.env,
		{ project_id: null, name: "Everything", schedule: WEEKLY, content: ALL, by },
		Date.now(),
		ORIGIN,
	);
	assert.ok(counted.count() <= REPORT_QUERIES, `${counted.count()} queries for ${REPORT_QUERIES} reserved`);
	assert.match(
		all.text,
		new RegExp(`\\nAnd ${games - PORTFOLIO_GAMES} more games: open the Portfolio, ${ORIGIN}/#/\\n`),
	);
	// An admin of two games sees those two only.
	const some: Principal = { kind: "user", id: "u", name: "Sam", role: "admin", games: [ids[0], ids[1]], write: true };
	const two = await renderReport(
		env,
		{ project_id: null, name: "Two", schedule: WEEKLY, content: ALL, by: { name: "Sam", principal: some } },
		Date.now(),
		ORIGIN,
	);
	assert.deepEqual(
		[...two.text.matchAll(/\n- (Many \d\d):/g)].map((m) => m[1]),
		["Many 00", "Many 01"],
	);
	assert.doesNotMatch(two.text, /more games/);
	for (const [i, id] of ids.entries())
		await api(`/games/${id}`, { method: "DELETE", body: { confirm: `Many ${String(i).padStart(2, "0")}` } });
});

test("rendering the worst game report stays within the queries the reports job reserves for it", async () => {
	const id = await playedDaily("Worst report", 30, () => 3);
	// An error resolved and back in a new version, a running experiment, a saved segment and dashboard.
	const crash = (install: string, ts: number, version = "1.0.0") =>
		event(install, ts, { type: "error", status: "error", name: "boom", version, fp: "00000000000000dd" });
	await append(env.DB, id, [crash("w1", noon(2)), crash("w2", noon(1))]);
	await api(`/games/${id}/errors/00000000000000dd`, { method: "PATCH", body: { status: "resolved" } });
	await append(env.DB, id, [crash("w3", Date.now() + 1, "1.0.1")]);
	const experiment = {
		id: "pace",
		name: "Pace",
		goal: "win",
		status: "running",
		variants: [
			{ name: "control", weight: 1, values: {} },
			{ name: "fast", weight: 1, values: { speed: 3 } },
		],
	};
	assert.equal((await api(`/games/${id}/experiments`, { method: "PUT", body: experiment })).status, 200);
	const assignments: Assignment[] = ["a", "b"].map((x, i) => ({
		experiment: "pace",
		install_id: `d1-i${i}`,
		variant: x === "a" ? "control" : "fast",
		day: dayOf(noon(1)),
	}));
	await append(env.DB, id, [], assignments);
	const def = { match: "all", rules: [{ kind: "first_seen", within_days: 30 }] };
	await api(`/games/${id}/segments/recent`, { method: "PUT", body: { name: "Recent", def } });
	await api(`/games/${id}/dashboards/mine`, { method: "PUT", body: { name: "Mine", layout: [{ metric: "dau" }] } });
	const counted = countingQueries();
	const msg = await renderReport(
		counted.env,
		{
			project_id: id,
			name: "Worst",
			schedule: { every: "month", hour: 0, monthday: 1 },
			content: { ...ALL, segment: "recent", dashboard: "mine" },
			by,
		},
		Date.now(),
		ORIGIN,
	);
	assert.ok(counted.count() <= REPORT_QUERIES, `${counted.count()} queries for ${REPORT_QUERIES} reserved`);
	assert.match(msg.text, /Came back: “boom” in 1\.0\.1/);
	assert.match(msg.text, /\n- Pace: /);
	assert.match(msg.text, /Segment “Recent”/);
	assert.equal(msg.url, `${ORIGIN}/#/g/${id}/d/mine`);
	assert.match(msg.text, /, against the 30 days before\./);
});

test("text sparklines scale between the smallest and largest value", () => {
	assert.equal(sparkline([0, 1, 2, 3, 4, 5, 6, 7]), "▁▂▃▄▅▆▇█");
	assert.equal(sparkline([5, 5, 5]), "▄▄▄");
	assert.equal(sparkline([0, null, 0]), "▁ ▁");
	assert.equal(sparkline([3]), "", "one value is no line");
});

test("the built-in dashboards a report may open are the admin's presets", () => {
	assert.deepEqual(
		BUILT_IN_DASHBOARDS.map((d) => [d.id, d.name]),
		PRESETS.map((p) => [p.id, p.name]),
	);
});

// --- when a report is due

test("a schedule's slot is the latest day, week or month start at its hour that has begun", () => {
	const at = (iso: string) => Date.parse(iso);
	// 2026-12-08 is a Tuesday.
	const now = at("2026-12-08T07:30Z");
	assert.equal(slotStart({ every: "day", hour: 6 }, now), at("2026-12-08T06:00Z"));
	assert.equal(slotStart({ every: "day", hour: 8 }, now), at("2026-12-07T08:00Z"));
	assert.equal(slotStart({ every: "week", hour: 8, weekday: 1 }, now), at("2026-12-07T08:00Z"));
	assert.equal(slotStart({ every: "week", hour: 7, weekday: 2 }, now), at("2026-12-08T07:00Z"));
	assert.equal(slotStart({ every: "week", hour: 8, weekday: 2 }, now), at("2026-12-01T08:00Z"));
	assert.equal(slotStart({ every: "month", hour: 0, monthday: 1 }, now), at("2026-12-01T00:00Z"));
	assert.equal(slotStart({ every: "month", hour: 9, monthday: 8 }, now), at("2026-11-08T09:00Z"));
	assert.equal(slotStart({ every: "month", hour: 0, monthday: 15 }, at("2026-01-03T00:00Z")), at("2025-12-15T00:00Z"));
});

test("a report is sent once per schedule slot", async (t) => {
	await noReports();
	const calls = posted(t);
	const id = await playedDaily("Once a slot", 7, () => 2);
	const ch = await hook("Report hook", "https://hooks.example.com/reports");
	const made = await api<{ id: string }>(`/games/${id}/reports`, {
		method: "POST",
		body: { name: "Weekly", schedule: WEEKLY, content: ALL, channels: [ch] },
	});
	// The first slot after it was set up: the one that had already started when it was made isn't its.
	const slot = slotStart(WEEKLY, Date.now() + 7 * DAY);
	const run = async (at: number) => {
		const [ran] = await runDue(env, at, "reports");
		assert.ok(ran.ok, ran.outcome);
		return calls.splice(0);
	};
	assert.deepEqual(await run(Date.now()), [], "a new report waits for its first slot");
	const first = await run(slot + MINUTE);
	assert.deepEqual(
		first.map((c) => [c.url, c.event]),
		[["https://hooks.example.com/reports", "report.sent"]],
	);
	assert.match(JSON.parse(first[0].body).text, /^Weekly\nOnce a slot · /);
	const row = await oneRow<{ last_sent: number; last_error: string | null }>(
		"SELECT last_sent, last_error FROM reports WHERE id = ?",
		made.body.id,
	);
	assert.deepEqual([row.last_sent, row.last_error], [slot + MINUTE, null]);
	for (let at = slot + 6 * MINUTE; at < slot + 2 * HOUR; at += 5 * MINUTE) assert.deepEqual(await run(at), []);
	assert.deepEqual(await run(slot + 7 * DAY - MINUTE), [], "not before the next slot");
	assert.equal((await run(slot + 7 * DAY)).length, 1, "the next week's slot");
	assert.deepEqual(await run(slot + 7 * DAY + 5 * MINUTE), []);
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Once a slot" } });
});

test("a run sends what fits its budget and says more are due; the rest go on the next tick", async (t) => {
	await noReports();
	const calls = posted(t);
	const id = await playedDaily("Busy Monday", 7, () => 2);
	const ch = await hook("Busy hook", "https://hooks.example.com/busy");
	// Two channels each: the first two reports take 4 of the run's 6 fetches.
	for (let i = 0; i < 4; i++) {
		const second = await hook(`Second ${i}`, `https://hooks.example.com/second-${i}`);
		await api(`/games/${id}/reports`, {
			method: "POST",
			body: { name: `Busy ${i}`, schedule: WEEKLY, content: ALL, channels: [ch, second] },
		});
	}
	const job = JOBS.find((j) => j.name === "reports");
	assert.ok(job);
	// Its budget: the read of every report, then two, each the claim of its slot, its rendering, the record of its
	// deliveries and the From address.
	assert.equal(job.budget, 1 + 2 * (REPORT_QUERIES + 3));
	assert.equal(job.fetches, 2 * 3);
	const at = slotStart(WEEKLY, Date.now() + 7 * DAY) + MINUTE;
	const counted = countingQueries();
	const [first] = await runDue(counted.env, at, "reports");
	assert.equal(first.outcome, "2 sent, more due");
	assert.ok(counted.count() <= job.budget + 3, `${counted.count()} queries for a budget of ${job.budget} and 3`);
	assert.ok(calls.length <= (job.fetches ?? 0), `${calls.length} fetches`);
	// Still due: the next tick sends the other two.
	assert.deepEqual(await runDue(env, at + 5 * MINUTE, "reports"), [{ name: "reports", ok: true, outcome: "2 sent" }]);
	assert.equal(calls.length, 8);
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Busy Monday" } });
});

test("a report claims its slot before it sends: a failed write of the outcomes never sends it twice", async (t) => {
	await noReports();
	const calls = posted(t);
	const id = await playedDaily("Claimed slot", 7, () => 2);
	const ch = await hook("Claimed hook", "https://hooks.example.com/claimed");
	await api(`/games/${id}/reports`, {
		method: "POST",
		body: { name: "Claimed", schedule: WEEKLY, content: ALL, channels: [ch] },
	});
	// D1 refuses every batch once the report went out: recording the deliveries fails.
	const DB = new Proxy(env.DB, {
		get(target, key) {
			if (key === "batch")
				return (statements: D1PreparedStatement[]) =>
					calls.length ? Promise.reject(new Error("D1 is down")) : target.batch(statements);
			const value: unknown = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	const at = slotStart(WEEKLY, Date.now() + 7 * DAY) + MINUTE;
	await runDue({ ...env, DB }, at, "reports");
	assert.equal(calls.length, 1);
	const row = await oneRow<{ last_sent: number; last_error: string | null }>(
		"SELECT last_sent, last_error FROM reports WHERE project_id = ?",
		id,
	);
	assert.equal(row.last_sent, at, "the slot was claimed before sending");
	assert.doesNotMatch(row.last_error ?? "", /making the report failed/, "it was made, and sent");
	assert.deepEqual(await runDue(env, at + 5 * MINUTE, "reports"), [{ name: "reports", ok: true, outcome: "0 sent" }]);
	assert.equal(calls.length, 1, "not sent twice");
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Claimed slot" } });
});

// --- who sees what

test("a report whose creator lost access isn't sent, and says why", async (t) => {
	await noReports();
	const calls = posted(t);
	const id = await playedDaily("Lost access", 7, () => 2);
	const ch = await hook("Lost hook", "https://hooks.example.com/lost");
	await env.DB.prepare(
		"INSERT INTO users (id, email, name, role, games, pw_hash, pw_salt, created_at) VALUES ('ed', 'ed@example.test', 'Ed', 'editor', ?, 'x', 'x', 0)",
	)
		.bind(JSON.stringify([id]))
		.run();
	const made = await api<{ id: string }>(`/games/${id}/reports`, {
		method: "POST",
		body: { name: "Ed's", schedule: WEEKLY, content: ALL, channels: [ch] },
	});
	// As if Ed had set it up.
	await env.DB.prepare("UPDATE reports SET created_by = 'user:ed' WHERE id = ?").bind(made.body.id).run();
	const at = slotStart(WEEKLY, Date.now() + 7 * DAY) + MINUTE;
	const preview = `/games/${id}/reports/${made.body.id}/preview`;
	assert.equal((await api<Preview>(preview)).status, 200, "Ed can still see the game");

	// Ed is moved off the game.
	await env.DB.prepare("UPDATE users SET games = '[]' WHERE id = 'ed'").run();
	const [ran] = await runDue(env, at, "reports");
	assert.deepEqual([ran.ok, ran.outcome], [true, "0 sent, 1 not sent"]);
	assert.deepEqual(calls, []);
	const listed = await api<{ reports: Report[] }>(`/games/${id}/reports`);
	const [report] = listed.body.reports;
	assert.equal(report.last_sent, at);
	assert.equal(
		report.last_error,
		"Not sent: Ed, who set this report up, can no longer analyse this game. Edit the report to make it yours, or delete it.",
	);
	const refused = await api<Refusal>(preview);
	assert.deepEqual([refused.status, refused.body.error], [409, report.last_error]);
	assert.equal((await api(`/games/${id}/reports/${made.body.id}/send`, { method: "POST" })).status, 409);

	// Removed altogether.
	await env.DB.prepare("DELETE FROM users WHERE id = 'ed'").run();
	await runDue(env, at + 7 * DAY, "reports");
	assert.match(
		(await oneRow<{ last_error: string }>("SELECT last_error FROM reports WHERE id = ?", made.body.id)).last_error,
		/^Not sent: whoever set this report up was removed or disabled\. /,
	);
	assert.deepEqual(calls, []);
	// Editing it makes it the editor's, and it goes out again.
	const edited = await api<{ report: Report }>(`/games/${id}/reports/${made.body.id}`, {
		method: "PUT",
		body: { name: "Mine now", schedule: WEEKLY, content: ALL, channels: [ch] },
	});
	assert.equal(edited.body.report.created_by, "admin_token");
	assert.equal(edited.body.report.last_error, null);
	assert.equal((await api(`/games/${id}/reports/${made.body.id}/send`, { method: "POST" })).status, 200);
	assert.equal(calls.length, 1);
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Lost access" } });
});

test("preview HTML contains no <script and no external URL other than the admin origin", async () => {
	const id = await playedDaily("Preview", 14, (n) => n);
	await append(env.DB, id, [
		event("p1", noon(1), {
			type: "error",
			status: "error",
			name: 'see https://evil.example/x <script src="https://evil.example/s.js"></script>',
			fp: "00000000000000ee",
		}),
	]);
	const game = await api<{ id: string }>(`/games/${id}/reports`, {
		method: "POST",
		body: { name: "Preview me", schedule: WEEKLY, content: ALL },
	});
	const portfolio = await api<{ id: string }>("/reports", {
		method: "POST",
		body: { name: "Portfolio preview", schedule: WEEKLY, content: { summary: true, findings: true } },
	});
	assert.equal(portfolio.status, 201);
	for (const path of [`/games/${id}/reports/${game.body.id}/preview`, `/reports/${portfolio.body.id}/preview`]) {
		const { status, body } = await api<Preview>(path);
		assert.equal(status, 200);
		assert.doesNotMatch(body.html, /<script/i);
		assert.doesNotMatch(body.html, /<(img|link|style|iframe|object|embed|form)\b/i);
		assert.doesNotMatch(body.html, /\son[a-z]+=/i);
		// The test's requests come from http://x: every link starts there. Game text may hold a URL, escaped as text.
		const links = [...body.html.matchAll(/(?:href|src)="([^"]*)"/g)].map((m) => m[1]);
		assert.ok(links.length > 0);
		for (const link of links) assert.ok(link.startsWith("http://x/"), link);
		assert.ok(body.text.length > 0);
	}
	await api(`/reports/${portfolio.body.id}`, { method: "DELETE" });
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Preview" } });
});

// --- the routes

test("reports are added, listed, changed, sent now and deleted; what a report sends is checked", async (t) => {
	await noReports();
	const calls = posted(t);
	const id = await playedDaily("Routes", 7, () => 2);
	const ch = await hook("Routes hook", "https://hooks.example.com/routes");
	const path = `/games/${id}/reports`;
	const add = (body: Record<string, unknown>) =>
		api<{ id: string; report: Report } & Refusal>(path, { method: "POST", body });
	const ok = { name: "Daily", schedule: { every: "day", hour: 7 }, content: { summary: true }, channels: [ch] };
	const made = await add(ok);
	assert.equal(made.status, 201);
	assert.deepEqual(made.body.report.schedule, { every: "day", hour: 7 });
	assert.deepEqual(made.body.report.content, { summary: true, findings: false, experiments: false, errors: false });
	assert.equal(made.body.report.created_by, "admin_token");
	const audit = await oneRow<{ target: string }>(
		"SELECT target FROM audit WHERE action = 'report.create' ORDER BY id DESC LIMIT 1",
	);
	assert.equal(audit.target, made.body.id);

	for (const [body, error] of [
		[{ ...ok, channels: ["nope"] }, `No channel nope: GET ${path} lists the channels.`],
		[{ ...ok, channels: [ch, "a", "b", "c"] }, "A report sends to at most 3 channels."],
		[{ ...ok, schedule: { every: "year", hour: 7 } }, "schedule.every must be day, week or month."],
		[{ ...ok, schedule: { every: "day", hour: 24 } }, "schedule.hour must be a whole number from 0 to 23 (UTC)."],
		[{ ...ok, schedule: { every: "week", hour: 7 } }, "schedule.weekday must be a whole number from 0 (Sunday) to 6."],
		[
			{ ...ok, schedule: { every: "month", hour: 7, monthday: 31 } },
			"schedule.monthday must be a whole number from 1 to 28.",
		],
		[{ ...ok, content: { summary: false } }, "Choose at least one of summary, findings, experiments and errors."],
		[
			{ ...ok, content: { summary: true, segment: "nope" } },
			`No saved segment "nope" in this game: GET /games/${id}/segments lists them.`,
		],
		[
			{ ...ok, content: { summary: true, dashboard: "nope" } },
			`No dashboard "nope" in this game: send a built-in one (engagement, retention, …) or one GET /games/${id}/dashboards lists.`,
		],
		[{ ...ok, name: "" }, "Send name as text, up to 80 characters."],
	] as const) {
		const refused = await add(body);
		assert.deepEqual([refused.status, refused.body.error], [400, error], JSON.stringify(body));
	}
	// A portfolio report has no game to narrow or open.
	const narrowed = await api<Refusal>("/reports", {
		method: "POST",
		body: { ...ok, content: { summary: true, segment: "x" } },
	});
	assert.deepEqual(
		[narrowed.status, narrowed.body.error],
		[400, "A portfolio report covers every game: leave segment and dashboard out."],
	);

	// An API token may read and send, not set a report up: the report would send as it.
	const secret = "mw_reports-token_secret";
	const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))).toString("hex");
	await env.DB.prepare(
		"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES ('reports-token', ?, 't', 'admin', '*', 1, 0)",
	)
		.bind(hash)
		.run();
	const byToken = await api<Refusal>(path, { method: "POST", body: ok, token: secret });
	assert.deepEqual(
		[byToken.status, byToken.body.error],
		[403, "Set up reports while signed in: a report sends what the member who set it up can see."],
	);
	assert.equal((await api(path, { token: secret })).status, 200);

	const listed = await api<{ reports: Report[]; channels: { id: string; name: string; kind: string }[] }>(path);
	assert.deepEqual(
		listed.body.reports.map((r) => r.name),
		["Daily"],
	);
	assert.ok(listed.body.channels.some((c) => c.id === ch && c.name === "Routes hook" && c.kind === "webhook"));
	// Game reports and portfolio reports are listed apart.
	assert.deepEqual((await api<{ reports: Report[] }>("/reports")).body.reports, []);

	const changed = await api<{ report: Report }>(`${path}/${made.body.id}`, {
		method: "PUT",
		body: { ...ok, name: "Weekly", schedule: WEEKLY, content: ALL },
	});
	assert.equal(changed.body.report.name, "Weekly");
	assert.deepEqual(changed.body.report.schedule, WEEKLY);

	const sent = await api<{ ok: boolean; deliveries: { id: string; ok: boolean }[] }>(`${path}/${made.body.id}/send`, {
		method: "POST",
	});
	assert.equal(sent.status, 200);
	assert.deepEqual(sent.body.deliveries, [{ id: ch, ok: true }]);
	assert.equal(calls.length, 1);
	const after = (await api<{ reports: Report[] }>(path)).body.reports[0];
	assert.ok(after.last_sent !== null && after.last_sent > 0, "sending now counts for the slot it falls in");

	const preview = await api<Preview>(`${path}/${made.body.id}/preview`);
	assert.equal(preview.body.subject.split(":")[0], "Weekly");

	assert.equal((await api(`${path}/${made.body.id}`, { method: "DELETE" })).status, 200);
	assert.equal((await api(`${path}/${made.body.id}`, { method: "DELETE" })).status, 404);
	assert.equal((await api(`${path}/${made.body.id}/preview`)).status, 404);
	// A portfolio report isn't reachable as a game's, nor a game's as a portfolio one.
	const portfolio = await api<{ id: string }>("/reports", { method: "POST", body: ok });
	assert.equal((await api(`${path}/${portfolio.body.id}/preview`)).status, 404);
	const game = await add(ok);
	assert.equal((await api(`/reports/${game.body.id}`, { method: "DELETE" })).status, 404);
	await api(`/reports/${portfolio.body.id}`, { method: "DELETE" });
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Routes" } });
});

test(`a deployment has at most ${MAX_REPORTS} reports: the 21st answers 409`, async () => {
	await noReports();
	const id = await newGame("Many reports");
	const body = { name: "R", schedule: WEEKLY, content: { summary: true } };
	for (let i = 0; i < MAX_REPORTS; i++) {
		const made = await api(i % 2 ? "/reports" : `/games/${id}/reports`, { method: "POST", body });
		assert.equal(made.status, 201, `report ${i + 1}`);
	}
	for (const path of ["/reports", `/games/${id}/reports`]) {
		const refused = await api<Refusal>(path, { method: "POST", body });
		assert.deepEqual(
			[refused.status, refused.body.error],
			[409, `A deployment has at most ${MAX_REPORTS} reports. Delete one to add another.`],
		);
	}
	await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Many reports" } });
	await noReports();
});

test(`one game holds at most ${MAX_SCOPE_REPORTS} reports, so it can't take every place in the deployment`, async () => {
	// An editor of one game may add its reports: the deployment's 20 places can't all be theirs.
	await noReports();
	const [full, other] = [await newGame("Full of reports"), await newGame("Room for reports")];
	const body = { name: "R", schedule: WEEKLY, content: { summary: true } };
	for (let i = 0; i < MAX_SCOPE_REPORTS; i++)
		assert.equal((await api(`/games/${full}/reports`, { method: "POST", body })).status, 201, `report ${i + 1}`);
	const refused = await api<Refusal>(`/games/${full}/reports`, { method: "POST", body });
	assert.deepEqual(
		[refused.status, refused.body.error],
		[
			409,
			`A game, and the portfolio, each have at most ${MAX_SCOPE_REPORTS} reports. Delete one of this one's to add another.`,
		],
	);
	assert.equal((await api(`/games/${other}/reports`, { method: "POST", body })).status, 201);
	assert.equal((await api("/reports", { method: "POST", body })).status, 201);
	for (const [game, name] of [
		[full, "Full of reports"],
		[other, "Room for reports"],
	])
		await api(`/games/${game}`, { method: "DELETE", body: { confirm: name } });
	await noReports();
});
