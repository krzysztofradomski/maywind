// The status heartbeat (src/jobs/status.ts, src/status.ts) and the public status page's JSON: 90 days of uptime per
// component from one check every 5 minutes, incident notes, and who may see it.

import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { hashPassword } from "../../src/auth.ts";
import { JOBS, PER_JOB, putSetting, runDue, TICK_BUDGET } from "../../src/jobs.ts";
import { beat, checkComponents, statusPage } from "../../src/status.ts";
import { COMPONENTS, type Component } from "../../src/status-shape.ts";
import {
	api,
	type Created,
	countingQueries,
	countingStatements,
	env,
	handle,
	oneRow,
	send,
	useWorker,
} from "../worker.ts";

useWorker();

const SLOT = 5 * 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Noon UTC, so a day is a whole day on both sides of it.
const NOW = Date.parse("2030-03-15T12:00:00Z");

type Page = Awaited<ReturnType<typeof statusPage>>;
type Day = Page["components"][number]["days"][number];

// One heartbeat per slot from `from` to `to` (exclusive), recorded as the status job records it, each up unless
// `down` says otherwise.
async function beats(
	component: Component,
	from: number,
	to: number,
	down: (ts: number) => boolean = () => false,
	step = SLOT,
) {
	const statements: D1PreparedStatement[] = [];
	for (let ts = from; ts < to; ts += step) statements.push(...beat(env.DB, [{ component, ok: !down(ts), ms: 1 }], ts));
	for (let i = 0; i < statements.length; i += 500) await env.DB.batch(statements.slice(i, i + 500));
}
const reset = () =>
	env.DB.batch([env.DB.prepare("DELETE FROM status_days"), env.DB.prepare("DELETE FROM status_notes")]);
const component = (page: Page, name: string) => {
	const found = page.components.find((c) => c.name === name);
	assert.ok(found, `no component ${name}`);
	return found;
};
const dayOf = (days: Day[], at: number) => {
	const found = days.find((d) => d.day === new Date(at).toISOString().slice(0, 10));
	assert.ok(found, "no such day");
	return found;
};
const count = async () => (await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM status_days")).n;
const statusJob = () => {
	const job = JOBS.find((j) => j.name === "status");
	assert.ok(job, "the status job is registered");
	return job;
};

test("a day with no checks shows as down, not up", async () => {
	await reset();
	// Checking from 5 days ago until 3 hours ago: the last 3 hours are missing.
	await beats("intake", NOW - 5 * DAY, NOW - 3 * HOUR);
	const intake = component(await statusPage(env.DB, NOW), "intake");
	assert.equal(intake.days.length, 90);
	// Before the first check nothing is known; a full day of checks is all up.
	assert.deepEqual(dayOf(intake.days, NOW - 40 * DAY), { day: "2030-02-03", up: 0, checks: 0 });
	assert.deepEqual(dayOf(intake.days, NOW - 2 * DAY), { day: "2030-03-13", up: 288, checks: 288 });
	// Today at 12:00 UTC: 144 slots are over, and the checks stopped at 09:00, so 36 of them are down.
	assert.deepEqual(dayOf(intake.days, NOW), { day: "2030-03-15", up: 108, checks: 144 });
	// A total outage (the heartbeats stopped): the component is down, never up.
	assert.equal(intake.now, "down");
	// A whole day with no check at all, once the deployment is older than it, is all down.
	await reset();
	await beats("intake", NOW - 5 * DAY, NOW - 4 * DAY);
	await beats("intake", NOW - 2 * DAY, NOW - HOUR);
	const gap = dayOf(component(await statusPage(env.DB, NOW), "intake").days, NOW - 3 * DAY);
	assert.deepEqual([gap.up, gap.checks], [0, 288]);
});

test("a component reads up while its latest check is up and recent, and down when that check failed", async () => {
	await reset();
	await beats("intake", NOW - 2 * DAY, NOW);
	await beats("config", NOW - 2 * DAY, NOW, (ts) => ts >= NOW - 3 * SLOT);
	const page = await statusPage(env.DB, NOW);
	assert.equal(component(page, "intake").now, "up");
	assert.equal(component(page, "config").now, "down");
	// Nothing was ever checked: no component to show, so nothing reads as up.
	await reset();
	assert.deepEqual((await statusPage(env.DB, NOW)).components, []);
});

test("a day's slots are counted once each, and the first day starts at the first check", async () => {
	await reset();
	await beats("admin", NOW - HOUR, NOW);
	const days = component(await statusPage(env.DB, NOW), "admin").days;
	// An hour of checks on a deployment an hour old: every slot that is over is up.
	assert.deepEqual([dayOf(days, NOW).up, dayOf(days, NOW).checks], [12, 12]);
});

test("statusPage reads with one batch, however many checks there are", async () => {
	await reset();
	// A beat an hour fills a row for each of 30 days: the page reads rows per day, not per check.
	await beats("intake", NOW - 30 * DAY, NOW, undefined, 3600e3);
	const counted = countingQueries();
	await statusPage(counted.env.DB, NOW);
	assert.ok(counted.count() <= 2, `${counted.count()} queries`);
});

test("/status.json is 404 unless the status page is public", async () => {
	await reset();
	await putSetting(env.DB, "status_page", null);
	assert.equal((await send("/status.json")).status, 404);
	assert.equal((await send("/status/")).status, 404);
	await putSetting(env.DB, "status_page", "public");
	try {
		const res = await send("/status.json");
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("cache-control"), "public, max-age=60");
		assert.match(res.headers.get("content-type") ?? "", /json/);
		const page = await res.json<Page>();
		assert.ok(Array.isArray(page.components) && Array.isArray(page.notes));
	} finally {
		await putSetting(env.DB, "status_page", null);
	}
	// The status host serves it without the setting.
	const own = { ...env, STATUS_HOST: "status.example.test" };
	assert.equal((await handle(new Request("http://status.example.test/status.json"), own)).status, 200);
	assert.equal((await handle(new Request("http://other.example.test/status.json"), own)).status, 404);
	// An empty STATUS_HOST matches nobody.
	assert.equal((await handle(new Request("http://x/status.json"), { ...env, STATUS_HOST: "" })).status, 404);
});

test("the demo host never serves status", async () => {
	await putSetting(env.DB, "status_page", "public");
	try {
		const demo = { ...env, DEMO_HOST: "demo.example.test", STATUS_HOST: "demo.example.test" };
		for (const path of ["/status.json", "/status/"])
			assert.equal((await handle(new Request(`http://demo.example.test${path}`), demo)).status, 404, path);
	} finally {
		await putSetting(env.DB, "status_page", null);
	}
});

test("a note shows until resolved", async () => {
	await reset();
	const made = await api<{ id: number }>("/status/notes", {
		method: "POST",
		body: { title: "Slow intake", body: "Events are delayed." },
	});
	assert.equal(made.status, 201);
	const shown = async () => (await statusPage(env.DB, Date.now())).notes;
	assert.deepEqual(
		(await shown()).map((n) => [n.title, n.body, n.resolved_at]),
		[["Slow intake", "Events are delayed.", null]],
	);
	assert.equal((await api(`/status/notes/${made.body.id}/resolve`, { method: "POST" })).status, 200);
	const resolved = await shown();
	assert.equal(resolved.length, 1);
	assert.equal(typeof resolved[0].resolved_at, "number");
	// Open notes come before resolved ones.
	await api("/status/notes", { method: "POST", body: { title: "Second", body: "Looking." } });
	assert.deepEqual(
		(await shown()).map((n) => n.title),
		["Second", "Slow intake"],
	);
	assert.equal((await api(`/status/notes/${made.body.id}`, { method: "DELETE" })).status, 200);
	assert.deepEqual(
		(await shown()).map((n) => n.title),
		["Second"],
	);
	assert.equal((await api(`/status/notes/${made.body.id}`, { method: "DELETE" })).status, 404);
	assert.equal((await api("/status/notes", { method: "POST", body: { title: "", body: "x" } })).status, 400);
	assert.equal((await api("/status/notes", { method: "POST", body: { title: "t" } })).status, 400);
});

test("/status.json holds no game names and no counts of games or events", async () => {
	await reset();
	const made = await api<Created>("/games", { method: "POST", body: { name: "Zebra Secret Quest" } });
	assert.equal(made.status, 201);
	await beats("intake", NOW - DAY, NOW);
	await putSetting(env.DB, "status_page", "public");
	try {
		const text = await (await send("/status.json")).text();
		assert.ok(!text.includes("Zebra Secret Quest"), text);
		assert.ok(!text.includes("Game A"), text);
		assert.ok(!text.includes(made.body.id), text);
		assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["components", "notes"]);
	} finally {
		await putSetting(env.DB, "status_page", null);
	}
});

test("the heartbeat checks the components and writes one row each, within its budget", async () => {
	await reset();
	const checks = await checkComponents(env);
	assert.deepEqual(
		checks.map((c) => c.component),
		["intake", "config", "admin", "jobs"],
		"email and ai are checked only where their binding is",
	);
	assert.ok(checks.every((c) => c.ok && c.ms >= 0));
	Object.assign(env, { EMAIL: { send: async () => ({ messageId: "m" }) } });
	try {
		assert.ok((await checkComponents(env)).some((c) => c.component === "email" && c.ok));
	} finally {
		Reflect.deleteProperty(env, "EMAIL");
	}
	// A KV that refuses a write (when the probe's key has expired) reads as down, not as an error that stops the job; so
	// does one that refuses a read, for both.
	const refusing = (method: "get" | "put") =>
		new Proxy(env.KEYS, {
			get(target, key) {
				if (key === method) return () => Promise.reject(new Error("no"));
				if (key === "get") return async () => null;
				const value: unknown = Reflect.get(target, key);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
	const state = async (KEYS: KVNamespace) =>
		(await checkComponents({ ...env, KEYS })).filter((c) => c.component === "intake" || c.component === "config");
	assert.deepEqual(
		(await state(refusing("put"))).map((c) => [c.component, c.ok]),
		[
			["intake", false],
			["config", true],
		],
	);
	assert.deepEqual(
		(await state(refusing("get"))).map((c) => [c.component, c.ok]),
		[
			["intake", false],
			["config", false],
		],
	);

	const job = statusJob();
	assert.equal(job.every, 5);
	const counted = countingQueries();
	const outcome = await job.run(counted.env, NOW);
	assert.ok(typeof outcome === "string" && outcome.startsWith("4 components"), JSON.stringify(outcome));
	assert.ok(counted.count() <= job.budget, `${counted.count()} queries, budget ${job.budget}`);
	// One row per component and day, however many beats the day has.
	assert.equal(await count(), 4);
	// The slot is the 5 minutes the time falls in; the same slot twice counts once, and its later check is the one kept.
	await job.run(env, NOW + 60_000);
	const recorded = countingStatements();
	await job.run(recorded.env, NOW + SLOT);
	assert.equal(await count(), 4);
	const intake = await oneRow<{ up: number; first_ts: number; last_ts: number; last_ok: number }>(
		"SELECT up, first_ts, last_ts, last_ok FROM status_days WHERE component = 'intake'",
	);
	assert.deepEqual(intake, { up: 2, first_ts: NOW, last_ts: NOW + SLOT, last_ok: 1 });
	// The heartbeat no longer deletes anything: old days go with the daily housekeeping (src/jobs/prune.ts).
	assert.ok(!recorded.sql.some((s) => /DELETE/i.test(s)), recorded.sql.join("\n"));
});

test("an hour of heartbeats writes the key store at most once", async () => {
	// The probe's key is written only when missing, and lasts a little over an hour: 288 beats a day cost 24 writes of
	// Free's 1000, not 288.
	await env.KEYS.delete("status:probe");
	let puts = 0;
	const KEYS = new Proxy(env.KEYS, {
		get(target, key) {
			if (key === "put")
				return (...args: Parameters<KVNamespace["put"]>) => {
					puts++;
					return target.put(...args);
				};
			const value: unknown = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	for (let i = 0; i < 12; i++) {
		const checks = await checkComponents({ ...env, KEYS });
		assert.ok(checks.find((c) => c.component === "intake")?.ok, `beat ${i}`);
	}
	assert.equal(puts, 1);
});

test("the same slot checked twice keeps the later answer and counts the slot once", async () => {
	await reset();
	await env.DB.batch(beat(env.DB, [{ component: "admin", ok: true, ms: 1 }], NOW));
	await env.DB.batch(beat(env.DB, [{ component: "admin", ok: false, ms: 1 }], NOW + 60_000));
	assert.deepEqual(await oneRow("SELECT up, last_ok FROM status_days WHERE component = 'admin'"), {
		up: 0,
		last_ok: 0,
	});
	await env.DB.batch(beat(env.DB, [{ component: "admin", ok: true, ms: 1 }], NOW + 2 * 60_000));
	assert.deepEqual(await oneRow("SELECT up, last_ok FROM status_days WHERE component = 'admin'"), {
		up: 1,
		last_ok: 1,
	});
});

test("the page reads one row per component and day, never the beats", async () => {
	await reset();
	// 100 days of every component, as 100 days of heartbeats leave them (the housekeeping would have dropped the oldest).
	await env.DB.prepare(
		`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99)
		INSERT INTO status_days (day, component, up, first_ts, last_ts, last_ok)
		SELECT date(?1 / 1000 - i * 86400, 'unixepoch'), c.value, 144, ?1 - i * 86400000, ?1 - i * 86400000, 1
		FROM n, json_each(?2) AS c`,
	)
		.bind(NOW, JSON.stringify(COMPONENTS))
		.run();
	let rowsRead = 0;
	const DB = new Proxy(env.DB, {
		get(target, key) {
			if (key === "batch")
				return async (statements: D1PreparedStatement[]) => {
					const results = await target.batch(statements);
					for (const r of results) rowsRead += r.meta.rows_read;
					return results;
				};
			const value: unknown = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	const page = await statusPage(DB, NOW);
	assert.equal(page.components.length, 6);
	// 6 components by 90 days at most, and the notes.
	assert.ok(rowsRead <= 6 * 91 + 50, `${rowsRead} rows read`);
});

test("the status job fits a tick alone, and runs through the runner", async () => {
	const job = statusJob();
	assert.ok(job.budget + PER_JOB + 1 <= TICK_BUDGET);
	assert.equal(job.fetches ?? 0, 0);
	await reset();
	const ran = await runDue(env, Date.now(), "status");
	assert.deepEqual(
		ran.map((r) => [r.name, r.ok]),
		[["status", true]],
	);
	assert.ok((await count()) >= 4);
});

test("PUT /settings/status_page needs manage_team on every game, and is audited", async () => {
	await putSetting(env.DB, "status_page", null);
	const password = "status password";
	const { hash, salt } = await hashPassword(password);
	await env.DB.prepare(
		"INSERT INTO users (id, email, name, role, games, pw_hash, pw_salt, created_at) VALUES ('st-ed', 'st-ed@example.test', 'Ed', 'editor', '*', ?, ?, 0)",
	)
		.bind(hash, salt)
		.run();
	const login = await api("/login", {
		method: "POST",
		token: null,
		body: { email: "st-ed@example.test", password },
		headers: { "cf-connecting-ip": "198.51.100.77", "x-forwarded-for": "198.51.100.77" },
	});
	assert.equal(login.status, 200);
	const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
	const as = { token: null, headers: { cookie, origin: "http://x" } };
	const refused = await api("/settings/status_page", { ...as, method: "PUT", body: { public: true } });
	assert.equal(refused.status, 403);
	assert.equal((await api("/status/notes", { ...as, method: "POST", body: { title: "t", body: "b" } })).status, 403);
	assert.equal((await send("/status.json")).status, 404);
	// The admin token may; it must say true or false.
	assert.equal((await api("/settings/status_page", { method: "PUT", body: { public: "yes" } })).status, 400);
	const set = await api<{ public: boolean }>("/settings/status_page", { method: "PUT", body: { public: true } });
	assert.equal(set.status, 200);
	assert.equal(set.body.public, true);
	assert.equal((await send("/status.json")).status, 200);
	const read = await api<{ status_page: { public: boolean } }>("/settings");
	assert.equal(read.body.status_page.public, true);
	assert.equal(
		(await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM audit WHERE action = 'settings.status_page'")).n,
		1,
	);
	await api("/settings/status_page", { method: "PUT", body: { public: false } });
	assert.equal((await send("/status.json")).status, 404);
	assert.equal((await api<{ status_page: { public: boolean } }>("/settings")).body.status_page.public, false);
});

// The Cache API as caches.default holds it on Workers: a response per URL. Node has none, so the test puts this one in
// place (Object.assign) and takes it away again.
function edgeCache(t: TestContext) {
	const stored = new Map<string, Response>();
	const keyOf = (key: RequestInfo | URL) => (key instanceof Request ? key.url : String(key));
	const cache = {
		match: async (key: RequestInfo | URL) => stored.get(keyOf(key))?.clone(),
		put: async (key: RequestInfo | URL, res: Response) => {
			stored.set(keyOf(key), res.clone());
		},
		delete: async (key: RequestInfo | URL) => stored.delete(keyOf(key)),
	};
	Object.assign(globalThis, { caches: { default: cache } });
	t.after(() => Reflect.deleteProperty(globalThis, "caches"));
	return stored;
}

test("the public page costs one D1 batch a minute: the edge cache keeps its answer, a 404 too, for 60 s", async (t) => {
	await reset();
	await putSetting(env.DB, "status_page", null);
	const stored = edgeCache(t);
	const counted = countingQueries();
	const get = (path: string, bindings: Env = counted.env, host = "x") =>
		handle(new Request(`http://${host}${path}`), bindings);
	// Private: the 404 is kept too, so a stranger polling it costs nothing.
	assert.equal((await get("/status.json")).status, 404);
	assert.ok(counted.count() <= 1, `${counted.count()} queries`);
	const before = counted.count();
	const again = await get("/status.json");
	assert.equal(again.status, 404);
	assert.equal(again.headers.get("cache-control"), "public, max-age=60");
	assert.equal((await get("/status/")).status, 404);
	assert.equal((await get("/status/")).status, 404);
	assert.ok(counted.count() <= before + 1, `${counted.count() - before} more queries`);
	assert.ok(stored.has("http://x/status.json") && stored.has("http://x/status/"), [...stored.keys()].join());
	// Switching the page on forgets this host's answers, so the admin sees the change at once.
	assert.equal((await api("/settings/status_page", { method: "PUT", body: { public: true } })).status, 200);
	try {
		assert.equal(stored.size, 0, [...stored.keys()].join());
		await beats("intake", Date.now() - HOUR, Date.now());
		const start = counted.count();
		const first = await get("/status.json");
		assert.equal(first.status, 200);
		assert.equal(counted.count() - start, 1, "one batch: the setting, the days and the notes");
		const body = await first.text();
		assert.equal(await (await get("/status.json")).text(), body);
		assert.equal(counted.count() - start, 1, "the second load came from the cache");
		// The page's files need only the visibility, kept the same way.
		const files = counted.count();
		await get("/status/");
		await get("/status/main.js");
		assert.ok(counted.count() - files <= 1, `${counted.count() - files} queries`);
		// Keyed by host: another hostname has answers of its own.
		const own = { ...counted.env, STATUS_HOST: "status.example.test" };
		assert.equal((await get("/status.json", own, "status.example.test")).status, 200);
		assert.ok(stored.has("http://status.example.test/status.json"));
	} finally {
		await api("/settings/status_page", { method: "PUT", body: { public: false } });
	}
	assert.equal((await get("/status.json")).status, 404, "switched off: forgotten again");
});
