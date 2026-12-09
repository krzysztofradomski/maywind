// The job runner (src/jobs.ts): one cron trigger every 5 minutes, or POST /api/jobs/run where there is no cron, starts
// each job that is due, one run at a time per job, within a tick's 45 D1 queries and 20 s. And the daily experiment
// review (src/jobs/experiments.ts): an experiment whose plan says auto stop or rollout acts on its own once the verdict
// is clear, and asks for a person (never acts) when a guardrail is hurt or the split is broken. The games here are
// built from real events and assignments, so the verdicts are the ones the Experiments page shows.

import assert from "node:assert/strict";
import { mock, type TestContext, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { MAX_EXPERIMENTS } from "../../sdk/wire.ts";
import { type Assignment, append, type EventRow, liveConfigKey } from "../../src/db.ts";
import worker from "../../src/index.ts";
import { reviewExperiments } from "../../src/jobs/experiments.ts";
import {
	EXPORT_LAST,
	EXPORT_SETTING,
	type ExportSettings,
	exportDay,
	exportGame,
	RUN_PAGES,
	WORK_BUDGET,
} from "../../src/jobs/export.ts";
import { BUDGET as PRUNE_BUDGET } from "../../src/jobs/prune.ts";
import {
	due,
	getSetting,
	JOBS,
	type Job,
	exportJob as makeExportJob,
	PER_JOB,
	perGame,
	putSetting,
	runDue,
	TICK_BUDGET,
	TICK_FETCHES,
} from "../../src/jobs.ts";
import {
	api,
	type Created,
	countingQueries,
	countingStatements,
	env,
	now,
	oneRow,
	type Refusal,
	today,
	useWorker,
} from "../worker.ts";

useWorker();

type Arm = { installs: number; goal: number; errors?: boolean };
type Notice = { projectId: string; text: string };

// One event as the game would send it, today.
const event = (install: string, type: string, name: string, status: string | null = null): EventRow => ({
	install_id: install,
	session_id: `s-${install}`,
	platform: "windows",
	runtime: "browser",
	version: "1.0.0",
	type,
	name,
	status,
	value: null,
	item: null,
	currency: null,
	fields: null,
	detail: null,
	fp: null,
	country: null,
	ts: now,
	day: today,
});

// A new game at config version 1 ({ speed: 1 }) running the given experiments, each with the variants control and
// fast. The arms say how many installs each variant has, how many of them reached the goal "win", and whether every
// session of theirs had an error. Every install is in every experiment, in the same arm.
async function game(
	experiments: { id: string; auto: string | null; values?: Record<string, unknown>; audience?: unknown }[],
	control: Arm,
	fast: Arm,
) {
	const { id } = (await api<Created>("/games", { method: "POST", body: { name: "Review" } })).body;
	await api(`/games/${id}/config`, { method: "PUT", body: { values: { speed: 1 }, expected_version: 0 } });
	for (const e of experiments) {
		const body = {
			id: e.id,
			name: e.id,
			goal: "win",
			status: "running",
			variants: [
				{ name: "control", weight: 1, values: {} },
				{ name: "fast", weight: 1, values: e.values ?? { speed: 3 } },
			],
			...(e.auto ? { plan: { primary: "goal", mde: 0.1, auto: e.auto } } : {}),
			...(e.audience ? { audience: e.audience } : {}),
		};
		assert.equal((await api(`/games/${id}/experiments`, { method: "PUT", body })).status, 200);
	}
	const events: EventRow[] = [];
	const assignments: Assignment[] = [];
	for (const [variant, arm] of [
		["control", control],
		["fast", fast],
	] as const)
		for (let i = 0; i < arm.installs; i++) {
			const install = `${variant}-${i}`;
			events.push(event(install, "progress", "level-1", "complete"));
			if (i < arm.goal) events.push(event(install, "design", "win"));
			if (arm.errors) events.push(event(install, "error", "crash", "error"));
			for (const e of experiments) assignments.push({ experiment: e.id, install_id: install, variant, day: today });
		}
	await append(env.DB, id, events, assignments);
	return id;
}

// fast reaches the goal six times as often: a winner well before the planned sample.
const WINS = [
	{ installs: 100, goal: 10 },
	{ installs: 100, goal: 60 },
] as const;

const configOf = async (game: string) =>
	(await api<{ version: number; values: Record<string, unknown> }>(`/games/${game}/config`)).body;
const statusOf = async (game: string, experiment = "pace") =>
	(
		await env.DB.prepare("SELECT status FROM experiments WHERE project_id = ? AND id = ?")
			.bind(game, experiment)
			.first<{ status: string }>()
	)?.status;
// What the job wrote to the audit log (the setup through the API writes entries of its own).
const auditOf = async (game: string) =>
	(
		await env.DB.prepare(
			"SELECT actor, actor_kind, action, target, detail FROM audit WHERE game = ? AND actor_kind = 'system' ORDER BY id",
		)
			.bind(game)
			.all<{ actor: string; actor_kind: string; action: string; target: string; detail: string | null }>()
	).results;
// A notify that records what it was asked to say.
function listening() {
	const heard: Notice[] = [];
	const notify = async (_env: Env, projectId: string, text: string) => {
		heard.push({ projectId, text });
	};
	return { heard, notify };
}

test("auto rollout proposes a winner once and never publishes it", async () => {
	// The verdict rests on assignments and events game clients send, which any holder of the public key can forge:
	// a winner is put to a member, never rolled out unattended.
	const id = await game([{ id: "pace", auto: "rollout" }], ...WINS);
	const { heard, notify } = listening();
	assert.equal(await reviewExperiments(env, id, Date.now(), notify), 1);
	assert.equal((await configOf(id)).version, 1, "nothing published");
	assert.equal(await statusOf(id), "running", "left for a member to roll out");
	assert.equal(heard.length, 1);
	assert.match(heard[0].text, /Experiment “pace” \(pace\) has a winner, fast: .*Roll it out from the Experiments page/);
	const [entry, ...more] = await auditOf(id);
	assert.deepEqual(more, []);
	assert.deepEqual(
		[entry.actor, entry.actor_kind, entry.action, entry.target],
		["system", "system", "experiment.rollout_proposed", "pace"],
	);
	assert.deepEqual(JSON.parse(entry.detail ?? "{}"), { state: "winner", variant: "fast" });

	// Told once: the next day's run stays quiet while the answer is the same.
	assert.equal(await reviewExperiments(env, id, Date.now(), notify), 0);
	assert.equal(heard.length, 1);
	assert.equal((await auditOf(id)).length, 1);
});

test("guardrail never rolls out and notifies", async () => {
	// fast wins on the goal, but every one of its sessions had an error.
	const id = await game([{ id: "pace", auto: "rollout" }], WINS[0], { ...WINS[1], errors: true });
	const { heard, notify } = listening();
	assert.equal(await reviewExperiments(env, id, Date.now(), notify), 1);
	assert.equal((await configOf(id)).version, 1, "nothing rolled out");
	assert.equal(await statusOf(id), "running", "nor stopped");
	assert.equal(heard.length, 1);
	assert.equal(heard[0].projectId, id);
	assert.match(heard[0].text, /pace/);
	assert.match(heard[0].text, /error-free sessions/i);
	const [entry, ...more] = await auditOf(id);
	assert.deepEqual(more, []);
	assert.deepEqual([entry.actor, entry.action, entry.target], ["system", "experiment.needs_attention", "pace"]);
	assert.equal((JSON.parse(entry.detail ?? "{}") as { state: string }).state, "guardrail");

	// Told once: the next run stays quiet while the state is the same.
	assert.equal(await reviewExperiments(env, id, Date.now(), notify), 0);
	assert.equal(heard.length, 1);
	assert.equal((await auditOf(id)).length, 1);

	// With no notify given, the audit entry is the notice (phase 5 brings channels).
	const other = await game([{ id: "pace", auto: "rollout" }], WINS[0], { ...WINS[1], errors: true });
	assert.equal(await reviewExperiments(env, other, Date.now()), 1);
	assert.deepEqual(
		(await auditOf(other)).map((e) => [e.actor, e.action]),
		[["system", "experiment.needs_attention"]],
	);
});

test("auto off never acts", async () => {
	for (const auto of ["off", null]) {
		const id = await game([{ id: "pace", auto }], ...WINS);
		const { heard, notify } = listening();
		assert.equal(await reviewExperiments(env, id, Date.now(), notify), 0, `auto ${auto}`);
		assert.equal((await configOf(id)).version, 1);
		assert.equal(await statusOf(id), "running");
		assert.deepEqual(await auditOf(id), []);
		assert.deepEqual(heard, []);
	}
});

test("auto stop stops a winner without rolling it out, and rollout stops a loser", async () => {
	const stop = await game([{ id: "pace", auto: "stop" }], ...WINS);
	assert.equal(await reviewExperiments(env, stop, Date.now()), 1);
	assert.equal((await configOf(stop)).version, 1);
	assert.equal(await statusOf(stop), "stopped");
	const [entry] = await auditOf(stop);
	assert.deepEqual([entry.actor, entry.action], ["system", "experiment.stop"]);
	assert.equal((JSON.parse(entry.detail ?? "{}") as { state: string }).state, "winner");

	const losing = await game([{ id: "pace", auto: "rollout" }], WINS[1], WINS[0]);
	assert.equal(await reviewExperiments(env, losing, Date.now()), 1);
	assert.equal((await configOf(losing)).version, 1, "the control is what everyone has already");
	assert.equal(await statusOf(losing), "stopped");
	assert.equal((JSON.parse((await auditOf(losing))[0].detail ?? "{}") as { state: string }).state, "loser");
});

// Gives an experiment a variant no install was assigned to: its split no longer matches its weights.
const breakSplit = (game: string, experiment: string) =>
	env.DB.prepare("UPDATE experiments SET variants = ? WHERE project_id = ? AND id = ?")
		.bind(
			JSON.stringify([
				{ name: "control", weight: 1, values: {} },
				{ name: "gone", weight: 1, values: { speed: 3 } },
			]),
			game,
			experiment,
		)
		.run();

test("one experiment failing leaves the others to run", async () => {
	const id = await game(
		[
			{ id: "pace", auto: "rollout" },
			{ id: "later", auto: "stop", values: { later: true } },
		],
		...WINS,
	);
	// pace's broken split asks for a look, and the channel is down; later is still stopped.
	await breakSplit(id, "pace");
	const failing = async () => {
		throw new Error("channel down");
	};
	assert.equal(await reviewExperiments(env, id, Date.now(), failing), 1);
	assert.equal(await statusOf(id, "later"), "stopped");
	assert.equal(await statusOf(id, "pace"), "running");
	assert.deepEqual(
		(await auditOf(id)).map((e) => [e.action, e.target]),
		[["experiment.stop", "later"]],
		"a notice that failed isn't recorded, so the next run tries again",
	);
});

test(`${MAX_EXPERIMENTS} experiments stay within D1's 50 statements a run`, async () => {
	const experiments = Array.from({ length: MAX_EXPERIMENTS }, (_, i) => ({
		id: `exp${i}`,
		auto: "stop",
		values: { [`k${i}`]: i },
	}));
	// The most a run does: every experiment read and judged, one stopped and one of the other nine noticed.
	const worst = await game(experiments, ...WINS);
	for (const e of experiments.slice(1)) await breakSplit(worst, e.id);
	const counted = countingStatements();
	assert.equal(await reviewExperiments(counted.env, worst, Date.now()), 2);
	assert.ok(counted.count() <= 50, `${counted.count()} statements`);
	// The rest are noticed one a run, each once.
	const noticed = [2];
	for (let run = 0; run < MAX_EXPERIMENTS && noticed.reduce((a, n) => a + n, 0) < MAX_EXPERIMENTS; run++)
		noticed.push(await reviewExperiments(env, worst, Date.now()));
	assert.deepEqual(noticed, [2, 1, 1, 1, 1, 1, 1, 1, 1]);
	assert.equal(await reviewExperiments(env, worst, Date.now()), 0);

	// Ten clear answers at once: one a run, the rest wait for the next.
	const id = await game(experiments, ...WINS);
	const stopped: number[] = [];
	for (let run = 0; run < MAX_EXPERIMENTS && stopped.reduce((a, n) => a + n, 0) < MAX_EXPERIMENTS; run++) {
		const again = countingStatements();
		stopped.push(await reviewExperiments(again.env, id, Date.now()));
		assert.ok(again.count() <= 50, `${again.count()} statements`);
	}
	assert.deepEqual(stopped, Array(MAX_EXPERIMENTS).fill(1));
	for (const e of experiments) assert.equal(await statusOf(id, e.id), "stopped");
});

// A webhook channel, and an alert of kind experiment on `game` that sends to it (and to `more`).
async function experimentAlert(game: string, target: string, more: string[] = []) {
	const channel = await api<{ id: string }>("/channels", {
		method: "POST",
		body: { name: target.slice(-40), kind: "webhook", target },
	});
	assert.equal(channel.status, 201);
	const made = await api(`/games/${game}/alerts`, {
		method: "POST",
		body: { name: "Experiments", rule: { kind: "experiment" }, channels: [channel.body.id, ...more] },
	});
	assert.equal(made.status, 201);
	return channel.body.id;
}
// What fetch was asked to post, while every address answers 200.
function posted(t: TestContext) {
	const calls: { url: string; body: string }[] = [];
	const fake = mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
		calls.push({
			url: input instanceof Request ? input.url : input.toString(),
			body: typeof init.body === "string" ? init.body : "",
		});
		return new Response("ok");
	});
	t.after(() => fake.mock.restore());
	return calls;
}

test("an experiment alert whose maker was disabled, or can no longer see the game, is told nothing", async (t) => {
	const calls = posted(t);
	await env.DB.prepare(
		"INSERT INTO users (id, email, name, role, games, created_at, disabled_at) VALUES ('gone-maker', 'gone@example.test', 'Gone', 'editor', '*', 0, 1), ('moved-maker', 'moved@example.test', 'Moved', 'editor', '[\"elsewhere\"]', 0, NULL)",
	).run();
	t.after(() => env.DB.prepare("DELETE FROM users WHERE id IN ('gone-maker', 'moved-maker')").run());
	for (const maker of ["gone-maker", "moved-maker"]) {
		const id = await game([{ id: "pace", auto: "rollout" }], WINS[0], { ...WINS[1], errors: true });
		await experimentAlert(id, `https://hooks.example.com/${maker}`);
		await env.DB.prepare("UPDATE alerts SET created_by = ? WHERE project_id = ?").bind(`user:${maker}`, id).run();
		assert.equal(await reviewExperiments(env, id, Date.now()), 1, "the audit entry is still the notice");
		assert.deepEqual(calls, [], maker);
	}
});

test("the review's notice goes to the channels of the game's experiment alerts", async (t) => {
	const calls = posted(t);
	const id = await game([{ id: "pace", auto: "rollout" }], WINS[0], { ...WINS[1], errors: true });
	await experimentAlert(id, "https://hooks.example.com/experiments");
	assert.equal(await reviewExperiments(env, id, Date.now()), 1);
	assert.deepEqual(
		calls.map((c) => c.url),
		["https://hooks.example.com/experiments"],
	);
	const sent = JSON.parse(calls[0].body) as { text: string; event: string; url: string; game: string };
	assert.match(sent.text, /Experiment “pace” \(pace\) won't roll out on its own: /);
	assert.equal(sent.event, "experiment.needs_attention");
	assert.equal(sent.game, id);
	assert.match(sent.url, new RegExp(`/#/g/${id}/tests$`));
	assert.deepEqual(
		(await auditOf(id)).map((e) => e.action),
		["experiment.needs_attention"],
	);
	// Muted, the alert's channels hear nothing; the audit entry is still the notice.
	const muted = await game([{ id: "pace", auto: "rollout" }], WINS[0], { ...WINS[1], errors: true });
	await experimentAlert(muted, "https://hooks.example.com/muted-experiments");
	const alert = (await api<{ alerts: { id: string }[] }>(`/games/${muted}/alerts`)).body.alerts[0].id;
	await api(`/games/${muted}/alerts/${alert}/mute`, { method: "POST", body: { hours: 24 } });
	calls.length = 0;
	assert.equal(await reviewExperiments(env, muted, Date.now()), 1);
	assert.deepEqual(calls, []);
});

// The bindings with a KV that counts its writes and fails them while `down` is set.
function flakyKv() {
	const state = { down: true, puts: 0 };
	const KEYS = new Proxy(env.KEYS, {
		get(target, name) {
			if (name === "put")
				return (k: string, v: string) => {
					state.puts++;
					if (state.down) throw new Error("429 Too Many Requests");
					return target.put(k, v);
				};
			const value: unknown = Reflect.get(target, name);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return { env: { ...env, KEYS }, state };
}
const liveOf = async (game: string) =>
	(await env.KEYS.get<{ v: number; experiments: { id: string }[] }>(liveConfigKey(game), "json")) ?? {
		v: 0,
		experiments: [],
	};

test("a live config a failed KV write left behind is republished by the next run", async () => {
	const id = await game([{ id: "pace", auto: "stop" }], ...WINS);
	const kv = flakyKv();
	await reviewExperiments(kv.env, id, Date.now());
	assert.equal(await statusOf(id), "stopped", "D1 has the stop");
	assert.deepEqual(
		(await auditOf(id)).map((e) => e.action),
		["experiment.stop"],
		"and so does the audit log",
	);
	const stale = await liveOf(id);
	assert.deepEqual([stale.v, stale.experiments.map((e) => e.id)], [1, ["pace"]], "KV still serves the test");

	// The next run finds KV behind D1 and writes it once; the run after finds nothing to do.
	kv.state.down = false;
	kv.state.puts = 0;
	assert.equal(await reviewExperiments(kv.env, id, Date.now()), 0);
	assert.equal(kv.state.puts, 1);
	const healed = await liveOf(id);
	assert.deepEqual([healed.v, healed.experiments], [1, []]);
	await reviewExperiments(kv.env, id, Date.now());
	assert.equal(kv.state.puts, 1, "a live config in step with D1 isn't written again");
});

// --- the job runner

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// Runs fn with the registry holding only `jobs`, then puts the registered jobs back.
async function withJobs<T>(jobs: Job[], fn: () => Promise<T>): Promise<T> {
	const registered = JOBS.splice(0, JOBS.length, ...jobs);
	try {
		return await fn();
	} finally {
		JOBS.splice(0, JOBS.length, ...registered);
	}
}
// A job that records when it ran. Each test names its own, since job_runs lasts the whole file.
function counter(name: string, over: Partial<Job> = {}) {
	const runs: number[] = [];
	const job: Job = {
		name,
		every: 60,
		budget: 1,
		run: async (_env, at) => {
			runs.push(at);
			return "counted";
		},
		...over,
	};
	return { job, runs };
}
// One firing of the cron trigger, as the runtime calls the Worker's scheduled handler.
const tick = (scheduledTime: number) => worker.scheduled({ scheduledTime, cron: "*/5 * * * *", noRetry() {} }, env);
type JobRun = {
	last_run: number | null;
	last_ok: number | null;
	last_error: string | null;
	running_since: number | null;
};
const runOf = (name: string) =>
	oneRow<JobRun>("SELECT last_run, last_ok, last_error, running_since FROM job_runs WHERE name = ?", name);

test("a 60-minute job runs once in an hour of 5-minute ticks", async () => {
	const { job, runs } = counter("hourly");
	const ten = Date.parse("2026-12-03T10:00Z");
	await withJobs([job], async () => {
		for (let t = ten; t < ten + HOUR; t += 5 * MINUTE) await tick(t);
		assert.deepEqual(runs, [ten]);
		await tick(ten + HOUR);
		assert.deepEqual(runs, [ten, ten + HOUR]);
	});
	assert.deepEqual(await runOf("hourly"), {
		last_run: ten + HOUR,
		last_ok: ten + HOUR,
		last_error: null,
		running_since: null,
	});
});

test("a daily job with at: 6 runs on the first tick at or after 06:00 UTC", () => {
	const daily6: Job = { name: "daily6", every: 1440, at: 6, budget: 1, run: async () => "" };
	assert.equal(due(daily6, Date.parse("2026-12-02T06:00Z"), Date.parse("2026-12-03T05:55Z")), false);
	assert.equal(due(daily6, Date.parse("2026-12-02T06:00Z"), Date.parse("2026-12-03T06:00Z")), true);
	assert.equal(due(daily6, Date.parse("2026-12-03T06:00Z"), Date.parse("2026-12-04T05:59Z")), false);
	assert.equal(due(daily6, null, Date.parse("2026-12-03T05:55Z")), true, "a job that never ran is due at once");
	// A run started by hand a few seconds after a boundary doesn't push the next one back by a tick.
	const hourly: Job = { name: "hourly", every: 60, budget: 1, run: async () => "" };
	assert.equal(due(hourly, Date.parse("2026-12-03T10:00:03Z"), Date.parse("2026-12-03T11:00Z")), true);
	assert.equal(due(hourly, Date.parse("2026-12-03T10:00:03Z"), Date.parse("2026-12-03T10:55Z")), false);
});

test("a job holding the lease is skipped; an expired lease is taken over", async () => {
	const { job, runs } = counter("leased", { every: 5 });
	const noon = Date.parse("2026-12-03T12:00Z");
	// A run that started 9 minutes ago may still be going.
	await env.DB.prepare("INSERT INTO job_runs (name, running_since) VALUES ('leased', ?)")
		.bind(noon - 9 * MINUTE)
		.run();
	await withJobs([job], async () => {
		assert.deepEqual(await runDue(env, noon), []);
		assert.deepEqual(runs, []);
		// Five minutes on it is 14 minutes old: that run died, and the next tick takes the job over.
		assert.deepEqual(await runDue(env, noon + 5 * MINUTE), [{ name: "leased", ok: true, outcome: "counted" }]);
		assert.deepEqual(runs, [noon + 5 * MINUTE]);
	});
	assert.equal((await runOf("leased")).running_since, null);

	// Two runners at once (cron fires while a run started by hand is still going): the job runs once.
	let started = 0;
	const slow: Job = {
		name: "slow",
		every: 5,
		budget: 1,
		run: async () => {
			started++;
			await new Promise((r) => setTimeout(r, 50));
			return "slow";
		},
	};
	await withJobs([slow], async () => {
		const both = await Promise.all([runDue(env, noon), runDue(env, noon)]);
		assert.equal(started, 1);
		assert.deepEqual(
			both.flat().map((r) => r.name),
			["slow"],
		);
	});
	assert.equal((await runOf("slow")).running_since, null);
});

test("one failing job doesn't stop the others and records its error", async () => {
	const broken: Job = {
		name: "broken",
		every: 60,
		budget: 1,
		run: async () => {
			throw new Error("D1 is down");
		},
	};
	const { job, runs } = counter("after-broken");
	const ten = Date.parse("2026-12-03T10:00Z");
	await withJobs([broken, job], async () => {
		assert.deepEqual(await runDue(env, ten), [
			{ name: "broken", ok: false, outcome: "Error: D1 is down" },
			{ name: "after-broken", ok: true, outcome: "counted" },
		]);
		assert.deepEqual(runs, [ten]);
		// It tries again in its next period, not on every tick.
		assert.deepEqual(await runDue(env, ten + 5 * MINUTE), []);
	});
	assert.deepEqual(await runOf("broken"), {
		last_run: ten,
		last_ok: null,
		last_error: "Error: D1 is down",
		running_since: null,
	});
});

test("a job whose budget doesn't fit the tick waits for the next one", async () => {
	// The tick has 45 D1 queries: 1 to read job_runs, then each job's budget plus 2 (its lease and its record).
	const big = counter("big", { budget: 40 });
	const small = counter("small", { budget: 3 });
	const ten = Date.parse("2026-12-03T10:00Z");
	await withJobs([big.job, small.job], async () => {
		assert.deepEqual(
			(await runDue(env, ten)).map((r) => r.name),
			["big"],
			"1 + 42 leaves 2, and small needs 5",
		);
		assert.deepEqual(
			(await runDue(env, ten + 5 * MINUTE)).map((r) => r.name),
			["small"],
		);
	});
	assert.deepEqual([big.runs, small.runs], [[ten], [ten + 5 * MINUTE]]);
});

test("a tick starts no job after 20 s of wall time; the job left runs on the next tick", async () => {
	mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-03T10:00Z") });
	try {
		const slow = counter("takes-21s", {
			run: async () => {
				mock.timers.tick(21_000);
				return "took 21 s";
			},
		});
		const next = counter("after-21s");
		const ten = Date.parse("2026-12-03T10:00Z");
		await withJobs([slow.job, next.job], async () => {
			assert.deepEqual(
				(await runDue(env, ten)).map((r) => r.name),
				["takes-21s"],
			);
			assert.deepEqual(
				(await runDue(env, ten + 5 * MINUTE)).map((r) => r.name),
				["after-21s"],
			);
		});
	} finally {
		mock.timers.reset();
	}
});

test("a daily per-game job visits each game once a day, one game a tick", async () => {
	const games = (await env.DB.prepare("SELECT id FROM projects ORDER BY id").all<{ id: string }>()).results.map(
		(r) => r.id,
	);
	assert.ok(games.length >= 3);
	const visits: string[] = [];
	const job = perGame("visit", 6, 1, async (_env, game) => {
		visits.push(game);
		if (game === games[1]) throw new Error("bad game");
		return "visited";
	});
	assert.equal(job.budget, 3, "the work's own budget, and 2 to find the next game and move the cursor");
	const six = Date.parse("2026-12-03T06:00Z");
	await withJobs([job], async () => {
		assert.deepEqual(await runDue(env, six), [{ name: "visit", ok: true, outcome: `${games[0]}: visited` }]);
		// One game failing leaves the walk going.
		assert.deepEqual(await runDue(env, six + 5 * MINUTE), [
			{ name: "visit", ok: false, outcome: `${games[1]}: Error: bad game` },
		]);
		for (let i = 2; i < games.length + 3; i++) await tick(six + i * 5 * MINUTE);
		assert.deepEqual(visits, games, "each game once, in id order, then done for the day");
		assert.equal((await runOf("visit")).last_run, six + (games.length - 1) * 5 * MINUTE);
		await tick(Date.parse("2026-12-04T05:55Z"));
		assert.equal(visits.length, games.length);
		// The next day's walk starts again from the first game.
		await tick(Date.parse("2026-12-04T06:00Z"));
		assert.deepEqual(visits.slice(games.length), [games[0]]);
	});
	assert.equal(await getSetting(env.DB, "cursor:visit"), `2026-12-04:${games[0]}`);
});

test("a per-game job stays on a game while its work says more, and goes on once it is done", async () => {
	const games = (await env.DB.prepare("SELECT id FROM projects ORDER BY id").all<{ id: string }>()).results.map(
		(r) => r.id,
	);
	const visits: string[] = [];
	let left = 2;
	const job = perGame("stay", 7, 1, async (_env, game) => {
		visits.push(game);
		if (game === games[0] && left-- > 0) return { outcome: "part done", more: true };
		return "done";
	});
	const seven = Date.parse("2026-12-03T07:00Z");
	await withJobs([job], async () => {
		assert.deepEqual(await runDue(env, seven), [{ name: "stay", ok: true, outcome: `${games[0]}: part done` }]);
		for (let i = 1; i < 4; i++) await tick(seven + i * 5 * MINUTE);
	});
	assert.deepEqual(visits, [games[0], games[0], games[0], games[1]]);
});

test("settings hold a value per key, and null removes it", async () => {
	assert.equal(await getSetting(env.DB, "mail.from"), null);
	await putSetting(env.DB, "mail.from", "a@example.com");
	await putSetting(env.DB, "mail.from", "b@example.com");
	assert.equal(await getSetting(env.DB, "mail.from"), "b@example.com");
	await putSetting(env.DB, "mail.from", null);
	assert.equal(await getSetting(env.DB, "mail.from"), null);
});

test("the registry: the status heartbeat, the alert jobs, the segment membership refresh and the experiment review, the reports, housekeeping, the export and the exchange rates", () => {
	assert.deepEqual(
		JOBS.map((j) => [j.name, j.every, j.at, j.budget, j.fetches ?? 0]),
		[
			["status", 5, undefined, 3, 0],
			["alerts-fast", 5, undefined, 6, 6],
			["alerts-daily", 1440, 1, 10, 12],
			["segment-members", 1440, 2, 4, 0],
			["experiment-review", 1440, 4, 19, 3],
			["reports", 5, undefined, 23, 6],
			["prune", 1440, 3, 20, 0],
			["export", 1440, 2, 23, 10],
			["fx", 1440, 16.5, 2, 1],
		],
	);
});

// The registered jobs don't fit one tick together: status and alerts-fast are pinned first on every tick, and each
// other job must fit a tick after them, while the runner rotates which of the others a tick offers the rest to first.
test("the pinned jobs start every tick, and each other job fits a tick after them", () => {
	assert.deepEqual(
		JOBS.filter((j) => j.pinned).map((j) => j.name),
		["status", "alerts-fast"],
	);
	const pinned = JOBS.filter((j) => j.pinned);
	// The runner reads job_runs once, and spends PER_JOB on each job besides its own budget.
	const queries = 1 + pinned.reduce((n, j) => n + j.budget + PER_JOB, 0);
	const fetches = pinned.reduce((n, j) => n + (j.fetches ?? 0), 0);
	for (const job of JOBS.filter((j) => !j.pinned)) {
		assert.ok(queries + job.budget + PER_JOB <= TICK_BUDGET, `${job.name}: ${job.budget} queries`);
		assert.ok(fetches + (job.fetches ?? 0) <= TICK_FETCHES, `${job.name}: ${job.fetches} fetches`);
	}
});

test("a tick starts with the job its 5-minute period points at, so each due job starts within JOBS.length ticks", async () => {
	// Five jobs, each due every tick and each too big to share one: a tick runs exactly one, in turn.
	const jobs = ["r0", "r1", "r2", "r3", "r4"].map((name) => counter(name, { every: 5, budget: 40 }));
	const start = Date.parse("2026-12-03T10:00Z");
	assert.equal(Math.floor(start / (5 * MINUTE)) % jobs.length, 0, "the rotation starts at the first job here");
	await withJobs(
		jobs.map((j) => j.job),
		async () => {
			const order: string[][] = [];
			for (let i = 0; i < jobs.length; i++) order.push((await runDue(env, start + i * 5 * MINUTE)).map((r) => r.name));
			assert.deepEqual(order, [["r0"], ["r1"], ["r2"], ["r3"], ["r4"]]);
			// Then round again.
			assert.deepEqual(
				(await runDue(env, start + jobs.length * 5 * MINUTE)).map((r) => r.name),
				["r0"],
			);
		},
	);
	// A job too big to share a tick with the one first in turn still waits at most JOBS.length ticks.
	const later = Date.parse("2026-12-03T11:00Z");
	const big = counter("big-first", { every: 5, budget: 40 });
	const small = counter("small-second", { every: 5, budget: 3 });
	await withJobs([big.job, small.job], async () => {
		const ran: string[] = [];
		for (let i = 0; i < 2; i++) ran.push(...(await runDue(env, later + i * 5 * MINUTE)).map((r) => r.name));
		assert.ok(ran.includes("big-first") && ran.includes("small-second"), ran.join());
	});
});

test("a day of ticks: status and alerts-fast run first on every one, every other job at least once per JOBS.length ticks", async () => {
	// The registered jobs with their real schedules and budgets, each run spending its whole budget (counted here
	// rather than sent to D1, to keep the day quick). The daily ones always say `more`, so they stay due all day: the
	// worst case for the jobs that share the rotation.
	let spent = 0;
	const fakes: Job[] = JOBS.map((job) => ({
		...job,
		run: async () => {
			spent += job.budget;
			return job.every === 5 ? "done" : { outcome: "more to do", more: true };
		},
	}));
	const midnight = Date.parse("2029-06-01T00:00Z");
	const ticks: string[][] = [];
	await withJobs(fakes, async () => {
		for (let i = 0; i < 288; i++) {
			const counted = countingQueries();
			spent = 0;
			const ran = await runDue(counted.env, midnight + i * 5 * MINUTE);
			assert.ok(counted.count() + spent <= TICK_BUDGET, `tick ${i}: ${counted.count() + spent} queries`);
			assert.ok(
				ran.every((r) => r.ok),
				JSON.stringify(ran),
			);
			ticks.push(ran.map((r) => r.name));
		}
	});
	for (const [i, names] of ticks.entries())
		assert.deepEqual(names.slice(0, 2), ["status", "alerts-fast"], `tick ${i}: ${names.join()}`);
	for (const job of JOBS) {
		const at = ticks.flatMap((names, i) => (names.includes(job.name) ? [i] : []));
		const gaps = [at[0] + 1, ...at.slice(1).map((i, k) => i - at[k]), 288 - (at.at(-1) ?? 0)];
		assert.ok(Math.max(...gaps) <= JOBS.length, `${job.name} ran at ticks ${at.join()}`);
	}
});

test("when every registered job is due, each starts within JOBS.length ticks", async (t) => {
	posted(t);
	// Years on, every job is due again.
	const start = Date.parse("2030-01-05T05:00Z");
	const started = new Set<string>();
	for (let i = 0; i < JOBS.length; i++) for (const r of await runDue(env, start + i * 5 * MINUTE)) started.add(r.name);
	assert.deepEqual([...started].sort(), JOBS.map((j) => j.name).sort());
});

test("the experiment review of the worst game stays within its budget", async (t) => {
	posted(t);
	const sent: unknown[] = [];
	const EMAIL: SendEmail = {
		send: async (m) => {
			sent.push(m);
			return { messageId: "m" };
		},
	};
	Object.assign(env, { EMAIL });
	await putSetting(env.DB, "mail:from", "review@game.example");
	t.after(async () => {
		Reflect.deleteProperty(env, "EMAIL");
		await putSetting(env.DB, "mail:from", null);
	});
	const experiments = Array.from({ length: MAX_EXPERIMENTS }, (_, i) => ({
		id: `exp${i}`,
		auto: "stop",
		values: { [`k${i}`]: i },
	}));
	// Every experiment read and judged, one stopped and one noticed, to three channels, one of them email (which
	// reads the From address). The live config is behind, but the stop writes it, so it isn't written twice.
	const worst = await game(experiments, ...WINS);
	for (const e of experiments.slice(1)) await breakSplit(worst, e.id);
	await env.KEYS.delete(liveConfigKey(worst));
	const mail = await api<{ id: string }>("/channels", {
		method: "POST",
		body: { name: "Review mail", kind: "email", target: "ops@example.com" },
	});
	const second = await api<{ id: string }>("/channels", {
		method: "POST",
		body: { name: "Second hook", kind: "webhook", target: "https://hooks.example.com/second" },
	});
	await experimentAlert(worst, "https://hooks.example.com/worst", [mail.body.id, second.body.id]);
	const at = Date.now();
	// The walk is at the game before this one, in the review's period (it starts at 04:00 UTC).
	const day = new Date(at - 4 * HOUR).toISOString().slice(0, 10);
	const before = await env.DB.prepare("SELECT MAX(id) AS id FROM projects WHERE id < ?")
		.bind(worst)
		.first<{ id: string | null }>();
	await putSetting(env.DB, "cursor:experiment-review", before?.id ? `${day}:${before.id}` : null);
	const counted = countingQueries();
	const ran = await runDue(counted.env, at, "experiment-review");
	assert.deepEqual(ran, [{ name: "experiment-review", ok: true, outcome: `${worst}: 2 actions` }]);
	assert.equal(sent.length, 1, "the notice went out by email too");
	const budget = JOBS.find((j) => j.name === "experiment-review")?.budget ?? 0;
	assert.ok(counted.count() <= budget + 3, `${counted.count()} queries for a budget of ${budget} and the runner's 3`);
	assert.ok(counted.count() <= 45, `${counted.count()} queries`);
});

// Adds an API token with this role, games and write flag; returns its secret.
async function apiToken(id: string, role: string, games: "*" | string[], write: boolean) {
	const secret = `mw_${id}_secret`;
	const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))).toString("hex");
	await env.DB.prepare(
		"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES (?, ?, ?, ?, ?, ?, 0)",
	)
		.bind(id, hash, id, role, games === "*" ? "*" : JSON.stringify(games), write ? 1 : 0)
		.run();
	return secret;
}

type Ran = { ran: { name: string; ok: boolean; outcome: string }[] };

test("POST /api/jobs/run needs manage_team", async () => {
	const run = (token: string | null, body?: unknown) =>
		api<Ran & Refusal>("/jobs/run", { method: "POST", token, body });
	assert.equal((await run(null)).status, 401);
	for (const [id, role, write] of [
		["jobs-editor", "editor", true],
		["jobs-owner-ro", "owner", false],
	] as const) {
		const refused = await run(await apiToken(id, role, "*", write));
		assert.deepEqual([refused.status, refused.body.error], [403, "Your role can't do that."], id);
	}
	// Jobs work across games: an admin of some games may not run them.
	const some = await run(await apiToken("jobs-admin-a", "admin", ["A"], true));
	assert.deepEqual([some.status, some.body.error], [403, "Only members with access to every game can run jobs."]);
	// An external scheduler calls it with an owner's API token (this route manages no one).
	const scheduler = await apiToken("jobs-scheduler", "owner", "*", true);
	const ran = await run(scheduler);
	assert.equal(ran.status, 200);
	assert.ok(Array.isArray(ran.body.ran));
	// One job, by name, now.
	const one = await run(scheduler, { job: "segment-members" });
	assert.equal(one.status, 200);
	assert.deepEqual(
		one.body.ran.map((r) => [r.name, r.ok]),
		[["segment-members", true]],
	);
	const unknown = await run(scheduler, { job: "nope" });
	assert.deepEqual(
		[unknown.status, unknown.body.error],
		[
			400,
			"job is one of status, alerts-fast, alerts-daily, segment-members, experiment-review, reports, prune, export, fx, or leave it out to run the jobs that are due.",
		],
	);
	assert.equal((await run(scheduler, { part: 1 })).status, 400);
	assert.equal((await run(scheduler, [1])).status, 400);

	type Listed = {
		jobs: { name: string; every: number; at: number | null; budget: number; fetches: number; due: boolean }[];
	};
	const listed = await api<Listed & Refusal>("/jobs", { token: scheduler });
	assert.equal(listed.status, 200);
	assert.deepEqual(
		listed.body.jobs.map((j) => [j.name, j.every, j.at, j.budget, j.fetches]),
		[
			["status", 5, null, 3, 0],
			["alerts-fast", 5, null, 6, 6],
			["alerts-daily", 1440, 1, 10, 12],
			["segment-members", 1440, 2, 4, 0],
			["experiment-review", 1440, 4, 19, 3],
			["reports", 5, null, 23, 6],
			["prune", 1440, 3, 20, 0],
			["export", 1440, 2, 23, 10],
			["fx", 1440, 16.5, 2, 1],
		],
	);
	assert.equal((await api("/jobs", { token: await apiToken("jobs-viewer", "viewer", "*", false) })).status, 403);
});

// The housekeeping job (src/jobs/prune.ts): each table has its own age, and a row just inside it stays.
const DAYS = 24 * 60 * 60_000;
const pruneJob = () => {
	const job = JOBS.find((j) => j.name === "prune");
	assert.ok(job, "the prune job is registered");
	return job;
};
const rows = async (table: string) => (await oneRow<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)).n;
const clearHousekeeping = () =>
	env.DB.batch(
		["audit", "ingest_health", "shares", "invites", "api_tokens", "status_days"].map((t) =>
			env.DB.prepare(`DELETE FROM ${t}`),
		),
	);

test("prune removes only rows past their age", async () => {
	await clearHousekeeping();
	const day = (ago: number) => new Date(now - ago * DAYS).toISOString().slice(0, 10);
	const audit = (ts: number) =>
		env.DB.prepare("INSERT INTO audit (ts, actor, actor_kind, action) VALUES (?, 'a', 'user', 'x')").bind(ts);
	const statusDay = (d: string) =>
		env.DB.prepare(
			"INSERT INTO status_days (day, component, up, first_ts, last_ts, last_ok) VALUES (?, 'intake', 1, 0, 0, 1)",
		).bind(d);
	const health = (d: string) =>
		env.DB.prepare("INSERT INTO ingest_health (project_id, day, reason, n) VALUES ('p', ?, 'r', 1)").bind(d);
	const share = (id: string, expires: number | null, revoked: number | null) =>
		env.DB.prepare(
			"INSERT INTO shares (project_id, id, token_hash, dashboard, created_by, created_at, expires_at, revoked_at) VALUES ('p', ?1, ?1, 'd', 'u', 1, ?2, ?3)",
		).bind(id, expires, revoked);
	const invite = (hash: string, expires: number, used: number | null) =>
		env.DB.prepare(
			"INSERT INTO invites (token_hash, user_id, purpose, expires_at, used_at) VALUES (?, 'u', 'invite', ?, ?)",
		).bind(hash, expires, used);
	const token = (id: string, expires: number | null, revoked: number | null) =>
		env.DB.prepare(
			"INSERT INTO api_tokens (id, hash, name, role, games, created_at, expires_at, revoked_at) VALUES (?1, ?1, 'n', 'viewer', '*', 1, ?2, ?3)",
		).bind(id, expires, revoked);
	await env.DB.batch([
		audit(now - 399 * DAYS),
		audit(now - 401 * DAYS),
		health(day(89)),
		health(day(91)),
		share("keep-expired", now - 29 * DAYS, null),
		share("old-expired", now - 31 * DAYS, null),
		share("keep-revoked", null, now - 29 * DAYS),
		share("old-revoked", null, now - 31 * DAYS),
		share("live", now + DAYS, null),
		share("forever", null, null),
		invite("used", now + DAYS, now - DAYS),
		invite("expired", now - DAYS, null),
		invite("pending", now + DAYS, null),
		token("expired", now - DAYS, null),
		token("live", now + DAYS, null),
		token("forever", null, null),
		token("revoked", null, now - DAYS),
		statusDay(day(90)),
		statusDay(day(92)),
	]);
	const outcome = await pruneJob().run(env, now);
	assert.equal(typeof outcome === "string" ? false : outcome.more, false);
	// The status page shows 90 days: the 91st is kept so the oldest it draws is whole.
	const left = async (sql: string) => (await env.DB.prepare(sql).all<{ k: string }>()).results.map((r) => r.k).sort();
	assert.deepEqual(await left("SELECT CAST(ts AS TEXT) AS k FROM audit"), [String(now - 399 * DAYS)]);
	assert.deepEqual(await left("SELECT day AS k FROM ingest_health"), [day(89)]);
	assert.deepEqual(await left("SELECT id AS k FROM shares"), ["forever", "keep-expired", "keep-revoked", "live"]);
	assert.deepEqual(await left("SELECT token_hash AS k FROM invites"), ["pending"]);
	// An expired token goes; a revoked one stays, so revoking twice and the token list behave as before.
	assert.deepEqual(await left("SELECT id AS k FROM api_tokens"), ["forever", "live", "revoked"]);
	assert.deepEqual(await left("SELECT day AS k FROM status_days"), [day(90)]);
});

test("prune continues on the next run while a table still has a full chunk", async () => {
	await clearHousekeeping();
	// 5000 per chunk and at most 20 queries: 90000 old rows is more than one run can delete (the read of the games
	// with a retention period, one query for each of the six tables, then the audit chunks that were full: 14 of 5000).
	await env.DB.prepare(
		`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 90000)
		INSERT INTO audit (ts, actor, actor_kind, action) SELECT ?, 'a', 'user', 'x' FROM n`,
	)
		.bind(now - 500 * DAYS)
		.run();
	const first = await pruneJob().run(env, now);
	assert.ok(typeof first !== "string" && first.more, "a full chunk was still left");
	assert.equal(await rows("audit"), 20000);
	const second = await pruneJob().run(env, now);
	assert.ok(typeof second !== "string" && !second.more, "the rest fitted");
	assert.equal(await rows("audit"), 0);
});

// A game's retention period (projects.retention_days): its events before the cut-off go, the installs stay.
// `n` events of `install` on the day `ago` days back, written straight in (a big game needs more than append batches).
const oldEvents = (game: string, install: string, ago: number, n = 1) =>
	env.DB.prepare(
		`WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ?4)
		INSERT INTO events (project_id, install_id, session_id, platform, runtime, version, type, name, ts, day)
		SELECT ?1, ?2, 's', 'windows', 'browser', '1.0.0', 'design', 'tap', ?3, date(?3 / 1000, 'unixepoch') FROM k`,
	)
		.bind(game, install, now - ago * DAYS, n)
		.run();
const eventsOf = async (game: string) =>
	(
		await env.DB.prepare(
			"SELECT install_id || ':' || COUNT(*) AS k FROM events WHERE project_id = ? GROUP BY install_id ORDER BY install_id",
		)
			.bind(game)
			.all<{ k: string }>()
	).results.map((r) => r.k);
const retained = async (name: string, days: number | null) => {
	const id = await newGame(name);
	await env.DB.prepare("UPDATE projects SET retention_days = ? WHERE id = ?").bind(days, id).run();
	return id;
};

test("prune deletes each game's events past its retention period, and keeps the rest and every install", async () => {
	await clearHousekeeping();
	const month = await retained("Retention 30", 30);
	const forever = await retained("Retention forever", null);
	for (const game of [month, forever]) {
		await oldEvents(game, "today", 0);
		await oldEvents(game, "day-30", 30, 2);
		await oldEvents(game, "day-31", 31, 3);
		await oldEvents(game, "day-400", 400);
		await env.DB.prepare(
			"INSERT INTO install_log (project_id, install_id, first_day, platform, runtime, version) VALUES (?, 'day-400', '2020-01-01', 'windows', 'browser', '1.0.0')",
		)
			.bind(game)
			.run();
	}
	const outcome = await pruneJob().run(env, now);
	assert.ok(typeof outcome !== "string" && !outcome.more, JSON.stringify(outcome));
	assert.match(typeof outcome === "string" ? outcome : outcome.outcome, /events 4\b/);
	assert.deepEqual(await eventsOf(month), ["day-30:2", "today:1"], "the 30th day back is the last one kept");
	assert.deepEqual(await eventsOf(forever), ["day-30:2", "day-31:3", "day-400:1", "today:1"], "kept forever");
	const installs = await oneRow<{ n: number }>(
		"SELECT COUNT(*) AS n FROM install_log WHERE project_id = ? AND install_id = 'day-400'",
		month,
	);
	assert.equal(installs.n, 1, "the install stays: retention removes events, not who played");
	for (const game of [month, forever])
		await api(`/games/${game}`, {
			method: "DELETE",
			body: { confirm: game === month ? "Retention 30" : "Retention forever" },
		});
});

test("a big game's retention takes several runs, and doesn't hold up a small game's", async () => {
	await clearHousekeeping();
	// More old events than one run's chunks can take: the budget less the read of the games and the six tables,
	// and the small game's one chunk, all of 5000.
	const big = await retained("Retention big", 7);
	const small = await retained("Retention small", 7);
	const chunks = PRUNE_BUDGET - 1 - 6 - 1;
	await oldEvents(big, "big-old", 8, chunks * 5000 + 1234);
	await oldEvents(big, "big-new", 6);
	await oldEvents(small, "small-old", 100, 3);
	await oldEvents(small, "small-new", 1);
	const first = await pruneJob().run(env, now);
	assert.ok(typeof first !== "string" && first.more, "the big game still has a full chunk left");
	assert.deepEqual(await eventsOf(small), ["small-new:1"], "the small game was done in the first run");
	assert.deepEqual(await eventsOf(big), ["big-new:1", "big-old:1234"]);
	const counted = countingQueries();
	const second = await pruneJob().run(counted.env, now);
	assert.ok(typeof second !== "string" && !second.more, "the rest fitted");
	assert.ok(counted.count() <= PRUNE_BUDGET, `${counted.count()} queries`);
	// The small game has nothing left before its cut-off, so the second run doesn't visit it.
	assert.equal(counted.count(), 1 + 6 + 1);
	assert.deepEqual(await eventsOf(big), ["big-new:1"]);
	for (const [game, name] of [
		[big, "Retention big"],
		[small, "Retention small"],
	])
		await api(`/games/${game}`, { method: "DELETE", body: { confirm: name } });
});

// --- the daily export (src/jobs/export.ts)

// One event of `install` on `day`, the n-th of the batch (its ts orders them within the day).
const dayEvent = (install: string, day: string, n: number): EventRow => ({
	...event(install, "design", `tap-${n}`),
	ts: Date.parse(`${day}T12:00:00Z`) + n,
	day,
});
const newGame = async (name: string) => (await api<Created>("/games", { method: "POST", body: { name } })).body.id;

// A game whose day D (2031-01-10) has 17 events from 5 installs, 3 of them first seen that day. The events of the days
// around it are written in between, so D's rids are interleaved with theirs; game A gets events on D too.
const D = "2031-01-10";
async function exportGameFixture(name: string) {
	const game = await newGame(name);
	await append(env.DB, game, [dayEvent("old-1", "2031-01-09", 0), dayEvent("old-2", "2031-01-09", 1)]);
	for (let batch = 0; batch < 3; batch++) {
		const rows: EventRow[] = [];
		for (let i = 0; i < 6; i++) {
			const n = batch * 6 + i;
			if (n < 17) rows.push(dayEvent(["old-1", "old-2", "new-1", "new-2", "new-3"][n % 5], D, n));
		}
		await append(env.DB, game, rows);
		await append(env.DB, game, [dayEvent("later", "2031-01-11", batch)]);
		await append(env.DB, "A", [dayEvent("other-game", D, batch)]);
	}
	const { results } = await env.DB.prepare(
		"SELECT rowid AS rid FROM events WHERE project_id = ? AND day = ? ORDER BY rowid",
	)
		.bind(game, D)
		.all<{ rid: number }>();
	assert.equal(results.length, 17);
	return { game, rids: results.map((r) => r.rid) };
}

type Written = Map<string, string[]>;
// A put that keeps each file's lines, gunzipped; `failAt` makes that call (counted from 1) throw instead.
function collector(failAt = 0) {
	const files: Written = new Map();
	let calls = 0;
	const put = async (key: string, body: Uint8Array) => {
		if (++calls === failAt) throw new Error("the bucket went away");
		assert.ok(!files.has(key), `${key} written twice`);
		files.set(key, gunzipSync(body).toString("utf8").split("\n").filter(Boolean));
	};
	return { files, put };
}
const ridsIn = (files: Written) =>
	[...files]
		.filter(([key]) => key.includes("/events/"))
		.flatMap(([, lines]) => lines.map((l) => (JSON.parse(l) as { rid: number }).rid));

const SMALL = { page: 4, part: 8 };

test("exportDay writes parts that together hold the day's events once", async () => {
	const { game, rids } = await exportGameFixture("Export whole");
	const { files, put } = collector();
	let runs = 0;
	for (let done = false; !done; runs++) done = (await exportDay(env, game, D, put, 10_000, SMALL)).done;
	assert.equal(runs, 1, "a small day fits one run");
	const events = [...files].filter(([key]) => key.includes("/events/"));
	assert.deepEqual(
		events.map(([key]) => key),
		[1, 2, 3].map((p) => `${game}/events/2031/01/10-000${p}.ndjson.gz`),
	);
	for (const [key, lines] of events) assert.ok(lines.length <= SMALL.part, `${key}: ${lines.length} events`);
	assert.deepEqual(ridsIn(files), rids, "every event of the day once, in rid order");
	const first = JSON.parse(events[0][1][0]) as { day: string; install: string };
	assert.deepEqual([first.day, first.install], [D, "old-1"]);
	const installs = files.get(`${game}/installs/2031/01/10-0001.ndjson.gz`);
	assert.deepEqual(
		installs?.map((l) => (JSON.parse(l) as { install: string }).install),
		["new-1", "new-2", "new-3"],
		"the installs first seen that day",
	);
	assert.equal(files.size, 4);
	assert.equal(await getSetting(env.DB, `export:${game}:${D}`), null, "a finished day leaves no cursor");
});

test("a stopped export resumes from its cursor, and its parts never overlap", async () => {
	const { game, rids } = await exportGameFixture("Export resumed");
	const { files, put } = collector();
	// One page a run: each run writes the part that page makes, and saves where it got to.
	const first = await exportDay(env, game, D, put, 10_000, { ...SMALL, pages: 1 });
	assert.deepEqual(first, { done: false, parts: 1 });
	const cursor = JSON.parse((await getSetting(env.DB, `export:${game}:${D}`)) ?? "null") as { part: number };
	assert.equal(cursor.part, 2);
	// A run that stops halfway: its second part's upload fails. The part it wrote before stays counted.
	const failing = collector(2);
	await assert.rejects(exportDay(env, game, D, failing.put, 10_000, { ...SMALL, pages: 4 }), /the bucket went away/);
	assert.deepEqual([...failing.files.keys()], [`${game}/events/2031/01/10-0002.ndjson.gz`]);
	for (const [key, lines] of failing.files) files.set(key, lines);
	// Later runs pick up after the last part written, never before it.
	for (let done = false; !done; ) done = (await exportDay(env, game, D, put, 10_000, SMALL)).done;
	assert.deepEqual(
		ridsIn(files).sort((a, b) => a - b),
		rids,
		"each event once across the stopped run",
	);
	const parts = [...files.keys()].filter((k) => k.includes("/events/"));
	assert.deepEqual(
		parts,
		parts.map((_, i) => `${game}/events/2031/01/10-${String(i + 1).padStart(4, "0")}.ndjson.gz`),
		"parts numbered in order, none written twice",
	);
	// A time budget already spent reads no page and writes nothing.
	assert.deepEqual(await exportDay(env, game, "2031-01-11", put, 0, SMALL), { done: false, parts: 0 });
});

const S3_ON: ExportSettings = {
	target: "s3",
	endpoint: "https://s3.example.com",
	bucket: "studio-exports",
	region: "auto",
	prefix: "maywind",
	games: "*",
};
// The export settings and the S3 secrets for one test.
async function exportOn(t: TestContext, s: ExportSettings) {
	await putSetting(env.DB, EXPORT_SETTING, JSON.stringify(s));
	Object.assign(env, { EXPORT_S3_KEY_ID: "AKIDTESTKEY", EXPORT_S3_SECRET: "test-secret-value-0000" });
	t.after(async () => {
		await putSetting(env.DB, EXPORT_SETTING, null);
		await putSetting(env.DB, EXPORT_LAST, null);
		Reflect.deleteProperty(env, "EXPORT_S3_KEY_ID");
		Reflect.deleteProperty(env, "EXPORT_S3_SECRET");
	});
}
// Points the export walk at `game` for the period of `at` (02:00 UTC): the game before it in id order was the last.
async function walkTo(game: string, at: number) {
	const ids = (await env.DB.prepare("SELECT id FROM projects ORDER BY id").all<{ id: string }>()).results.map(
		(r) => r.id,
	);
	const i = ids.indexOf(game);
	const day = new Date(at).toISOString().slice(0, 10);
	await putSetting(env.DB, "cursor:export", i > 0 ? `${day}:${ids[i - 1]}` : null);
}
const exportJob = () => {
	const job = JOBS.find((j) => j.name === "export");
	assert.ok(job);
	return job;
};
type LastRun = { day: string; game: string; files: number; error: string | null; fix: string | null };
const lastRun = async () => JSON.parse((await getSetting(env.DB, EXPORT_LAST)) ?? "null") as LastRun | null;

test("the export job is a no-op when export is off", async () => {
	await putSetting(env.DB, EXPORT_SETTING, null);
	const counted = countingQueries();
	const ran = await runDue(counted.env, Date.parse("2031-02-01T02:00Z"), "export");
	assert.deepEqual(ran, [{ name: "export", ok: true, outcome: "export is off" }]);
	// The runner's read of job_runs, its lease and its record, and the job's one read of the setting.
	assert.equal(counted.count(), 4);
});

test("an S3 error is stored with its code and fix, the other jobs run, and the next day tries again", async (t) => {
	const game = await newGame("Export denied");
	await append(env.DB, game, [dayEvent("i1", "2031-03-01", 0), dayEvent("i1", "2031-03-02", 1)]);
	await exportOn(t, { ...S3_ON, games: [game] });
	let denied = true;
	const sent: string[] = [];
	const fake = mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
		sent.push(`${init.method} ${input instanceof Request ? input.url : input.toString()}`);
		return denied
			? new Response("<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>", { status: 403 })
			: new Response(null, { status: 200 });
	});
	t.after(() => fake.mock.restore());
	const other = counter("beside-export", { every: 5 });
	const two = Date.parse("2031-03-02T02:00Z");
	await walkTo(game, two);
	await withJobs([exportJob(), other.job], async () => {
		const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
		const ran = (await runDue(env, two)).sort(byName);
		assert.deepEqual(ran, [
			{ name: "beside-export", ok: true, outcome: "counted" },
			{ name: "export", ok: false, outcome: `${game}: S3Error: AccessDenied: Access Denied` },
		]);
		const last = await lastRun();
		assert.deepEqual(
			[last?.day, last?.game, last?.files, last?.error],
			["2031-03-01", game, 0, "AccessDenied: Access Denied"],
		);
		assert.match(last?.fix ?? "", /permission/);
		assert.match((await runOf("export")).last_error ?? "", /AccessDenied/);
		// The next day the job is due again, and with the key fixed it finishes the failed day, then that day.
		denied = false;
		const next = Date.parse("2031-03-03T02:00Z");
		await walkTo(game, next);
		const retried = (await runDue(env, next)).sort(byName);
		assert.deepEqual(
			retried.map((r) => [r.name, r.ok]),
			[
				["beside-export", true],
				["export", true],
			],
		);
		const after = (await runDue(env, next + 5 * MINUTE)).find((r) => r.name === "export");
		assert.equal(after?.ok, true, JSON.stringify(after));
	});
	for (const day of ["01", "02"])
		assert.ok(
			sent.includes(`PUT https://s3.example.com/studio-exports/maywind/${game}/events/2031/03/${day}-0001.ndjson.gz`),
			sent.join("\n"),
		);
	const last = await lastRun();
	assert.deepEqual([last?.day, last?.error, last?.fix], ["2031-03-02", null, null]);
	const stored = await env.DB.prepare("SELECT key, value FROM settings").all();
	assert.ok(!JSON.stringify(stored.results).includes("test-secret-value"), "the secret is never stored");
});

test("an export run stays within its budget and fetches, and the job walks only the selected games", async (t) => {
	const { game } = await exportGameFixture("Export budget");
	const settings: ExportSettings = {
		...S3_ON,
		target: "r2",
		endpoint: null,
		bucket: null,
		region: null,
		games: [game],
	};
	await exportOn(t, settings);
	const keys: string[] = [];
	const EXPORTS = {
		put: async (key: string) => {
			keys.push(key);
			return null;
		},
		delete: async () => {},
	};
	Object.assign(env, { EXPORTS });
	t.after(() => Reflect.deleteProperty(env, "EXPORTS"));
	const at = Date.parse("2031-01-11T02:00Z");
	// One event a page and two a part: the run reads every page its budget allows.
	const counted = countingQueries();
	const outcome = await exportGame(counted.env, settings, game, at, { page: 1, part: 2 });
	assert.ok(typeof outcome !== "string" && outcome.more, "17 events at one a page take more than one run");
	// The walker's write that keeps it on this game is the last query of the work's budget.
	assert.ok(counted.count() <= WORK_BUDGET - 1, `${counted.count()} queries`);
	assert.equal(keys.length, RUN_PAGES / 2, "a part every two pages");
	assert.ok(
		keys.every((k) => k.startsWith(`maywind/${game}/events/2031/01/10-`)),
		keys.join(),
	);
	assert.equal(
		exportJob().budget,
		WORK_BUDGET + 7,
		"and the settings read, the queue, the walk's two lookups, the again read, the restart and the cursor",
	);
	assert.equal(exportJob().fetches, RUN_PAGES, "a part takes a page at least: at most one upload a page");
	assert.equal(await exportGame(env, settings, "A", at), "not selected");
});

test("the last-run record counts every game's files for the day, and keeps a game's error until that game's day is done", async (t) => {
	const failing = await newGame("Export record failing");
	const fine = await newGame("Export record fine");
	const day = "2031-04-01";
	for (const game of [failing, fine]) await append(env.DB, game, [dayEvent("r1", day, 0), dayEvent("r2", day, 1)]);
	const settings: ExportSettings = { ...S3_ON, target: "r2", endpoint: null, bucket: null, region: null };
	await exportOn(t, settings);
	let broken = true;
	const EXPORTS = {
		put: async (key: string) => {
			if (broken && key.includes(`/${failing}/`)) throw new Error("the bucket went away");
			return null;
		},
		delete: async () => {},
	};
	Object.assign(env, { EXPORTS });
	t.after(() => Reflect.deleteProperty(env, "EXPORTS"));
	const at = Date.parse("2031-04-02T02:00Z");
	await assert.rejects(exportGame(env, settings, failing, at), /the bucket went away/);
	// Another game's day goes well: its files add to the day's count, and the failed game's error stays on the record.
	assert.equal(await exportGame(env, settings, fine, at), `${day}: 2 files written, the day is done`);
	let last = await lastRun();
	assert.deepEqual(
		[last?.day, last?.files, last?.game, last?.error],
		[day, 2, failing, "the bucket went away"],
		"every game's files that day, and the error of the game it names",
	);
	// The failed game's day done, its error goes.
	broken = false;
	await exportGame(env, settings, failing, at);
	last = await lastRun();
	assert.deepEqual([last?.day, last?.files, last?.error], [day, 4, null]);
});

// An R2 binding that keeps each key written (never one twice), and fails the put calls numbered in `failAt`.
function keptBucket(t: TestContext, failAt: number[] = []) {
	const keys: string[] = [];
	let calls = 0;
	const EXPORTS = {
		put: async (key: string) => {
			if (failAt.includes(++calls)) throw new Error("the bucket went away");
			assert.ok(!keys.includes(key), `${key} written twice`);
			keys.push(key);
			return null;
		},
		delete: async () => {},
	};
	Object.assign(env, { EXPORTS });
	t.after(() => Reflect.deleteProperty(env, "EXPORTS"));
	return keys;
}
const R2_ON: ExportSettings = { ...S3_ON, target: "r2", endpoint: null, bucket: null, region: null, prefix: "" };

test("a day whose export failed is finished by the next day's run before that day, its parts never overlapping", async (t) => {
	const game = await newGame("Export retried");
	const [d1, d2] = ["2031-05-01", "2031-05-02"];
	await append(env.DB, game, [dayEvent("r1", d1, 0), dayEvent("r1", d1, 1), dayEvent("r1", d1, 2)]);
	await append(env.DB, game, [dayEvent("r1", d2, 0)]);
	const settings: ExportSettings = { ...R2_ON, games: [game] };
	await exportOn(t, settings);
	// One event a part: the first part of d1 is written, the second fails.
	const keys = keptBucket(t, [2]);
	const sizes = { page: 1, part: 1 };
	await assert.rejects(exportGame(env, settings, game, Date.parse("2031-05-02T02:00Z"), sizes), /went away/);
	assert.deepEqual(keys, [`${game}/events/2031/05/01-0001.ndjson.gz`]);
	// The next day's run finishes d1 first, from the part after the last one written, then goes on to d2.
	const next = Date.parse("2031-05-03T02:00Z");
	assert.deepEqual(await exportGame(env, settings, game, next, sizes), {
		outcome: `${d1}: 3 files written, the day is done`,
		more: true,
	});
	assert.equal(await exportGame(env, settings, game, next, sizes), `${d2}: 1 files written, the day is done`);
	assert.deepEqual(keys, [
		`${game}/events/2031/05/01-0001.ndjson.gz`,
		`${game}/events/2031/05/01-0002.ndjson.gz`,
		`${game}/events/2031/05/01-0003.ndjson.gz`,
		`${game}/installs/2031/05/01-0001.ndjson.gz`,
		`${game}/events/2031/05/02-0001.ndjson.gz`,
	]);
	assert.equal(await getSetting(env.DB, `export:${game}:${d1}`), null, "d1's cursor is gone with its day");
});

test("a missing bucket leaves the day to be tried again, and a day more than 7 days back is given up and said so", async (t) => {
	const game = await newGame("Export given up");
	const day = "2031-06-01";
	await append(env.DB, game, [dayEvent("g1", day, 0)]);
	const settings: ExportSettings = { ...R2_ON, games: [game] };
	await exportOn(t, settings);
	// No EXPORTS binding: the day can't be written, but it is remembered.
	await assert.rejects(exportGame(env, settings, game, Date.parse("2031-06-02T02:00Z")), /EXPORTS/);
	assert.ok(await getSetting(env.DB, `export:${game}:${day}`), "the day is left to try again");
	// Nine days on it is too old to try: dropped, and the record says which day was given up.
	keptBucket(t);
	const late = Date.parse("2031-06-10T02:00Z");
	assert.equal(await exportGame(env, settings, game, late), "2031-06-09: 0 files written, the day is done");
	assert.equal(await getSetting(env.DB, `export:${game}:${day}`), null);
	const last = await lastRun();
	assert.deepEqual([last?.game, last?.day], [game, "2031-06-09"]);
	assert.match(last?.error ?? "", /Gave up on 2031-06-01 after 7 days/);
	assert.match(last?.fix ?? "", /Data page/);
});

test("a game with a backlog doesn't hold up the games after it: each game with work takes a turn", async (t) => {
	// The game first in id order has more than a run's worth; before, every run went back to it until it was done, so
	// a game after it could go a whole day unexported (and, having no cursor, never get that day).
	const [behind, waiting] = [await newGame("Export behind"), await newGame("Export waiting")].sort();
	const day = "2031-07-01";
	await append(
		env.DB,
		behind,
		Array.from({ length: 25 }, (_, i) => dayEvent(`b${i}`, day, i)),
	);
	await append(env.DB, waiting, [dayEvent("w1", day, 0)]);
	await exportOn(t, { ...R2_ON, games: [behind, waiting] });
	const keys = keptBucket(t);
	const at = Date.parse("2031-07-02T02:00Z");
	// Other tests' games left days queued (saving the settings would have cleared them): only these two have work.
	await env.DB.prepare("DELETE FROM settings WHERE key GLOB 'export:*:*' OR key = 'export:queued'").run();
	await walkTo(behind, at);
	await withJobs([makeExportJob({ page: 1, part: 1 })], async () => {
		await runDue(env, at, "export");
		// Yesterday is queued for every selected game, so one the walk hasn't reached keeps its day.
		assert.equal(await getSetting(env.DB, `export:${waiting}:${day}`), "null");
		await runDue(env, at + 5 * MINUTE, "export");
		assert.ok(keys.includes(`${waiting}/events/2031/07/01-0001.ndjson.gz`), "the waiting game had its turn");
		assert.ok(await getSetting(env.DB, `export:${behind}:${day}`), "while the game behind isn't done");
		// The game behind finishes in its next turns; no file is written twice (keptBucket checks), and then the job
		// is done for the day.
		for (let run = 2; run < 9; run++) await runDue(env, at + run * 5 * MINUTE, "export");
		assert.equal(await getSetting(env.DB, `export:${behind}:${day}`), null);
		assert.equal(keys.filter((k) => k.startsWith(`${behind}/events/`)).length, 25);
		assert.deepEqual(
			(await runDue(env, at + 9 * 5 * MINUTE, "export")).map((r) => r.outcome),
			[`every game done for 2031-07-02`],
		);
		assert.ok(!(await runDue(env, at + 10 * 5 * MINUTE)).some((r) => r.name === "export"), "and then it isn't due");
	});
});

test("an erased or reset game, and one taken out of the export, leave no export cursor", async () => {
	const games = [await newGame("Export erased"), await newGame("Export kept"), await newGame("Export dropped")];
	const [erased, kept, dropped] = games;
	for (const g of games) await putSetting(env.DB, `export:${g}:2031-08-01`, "null");
	const cursors = async () =>
		(
			await env.DB.prepare("SELECT key FROM settings WHERE key LIKE 'export:%:2031-08-01'").all<{ key: string }>()
		).results
			.map((r) => r.key)
			.sort();
	assert.equal((await api(`/games/${erased}`, { method: "DELETE", body: { confirm: "Export erased" } })).status, 200);
	const EXPORTS = { put: async () => null, delete: async () => {} };
	Object.assign(env, { EXPORTS });
	const saved = await api("/settings/export", { method: "PUT", body: { target: "r2", games: [kept] } });
	Reflect.deleteProperty(env, "EXPORTS");
	await putSetting(env.DB, EXPORT_SETTING, null);
	assert.equal(saved.status, 200, JSON.stringify(saved.body));
	assert.deepEqual(await cursors(), [`export:${kept}:2031-08-01`], `${dropped} and ${erased} are gone`);
	await env.DB.prepare("DELETE FROM settings WHERE key LIKE 'export:%:2031-08-01'").run();
});
