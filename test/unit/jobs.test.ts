// The daily experiment review (src/jobs/experiments.ts): an experiment whose plan says auto stop or rollout acts on its
// own once the verdict is clear, and asks for a person (never acts) when a guardrail is hurt or the split is broken.
// The games here are built from real events and assignments, so the verdicts are the ones the Experiments page shows.

import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_EXPERIMENTS } from "../../sdk/wire.ts";
import { type Assignment, append, type EventRow, liveConfigKey } from "../../src/db.ts";
import { reviewExperiments } from "../../src/jobs/experiments.ts";
import { api, type Created, countingStatements, env, now, today, useWorker } from "../worker.ts";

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

test("auto rollout acts on a winner once", async () => {
	const id = await game([{ id: "pace", auto: "rollout" }], ...WINS);
	const { heard, notify } = listening();
	assert.equal(await reviewExperiments(env, id, Date.now(), notify), 1);
	const config = await configOf(id);
	assert.deepEqual([config.version, config.values], [2, { speed: 3 }], "fast's values join the base values");
	assert.equal(await statusOf(id), "stopped");
	const [entry, ...more] = await auditOf(id);
	assert.deepEqual(more, []);
	assert.deepEqual(
		[entry.actor, entry.actor_kind, entry.action, entry.target],
		["system", "system", "experiment.rollout", "pace"],
	);
	assert.deepEqual(JSON.parse(entry.detail ?? "{}"), { variant: "fast", percent: 100, version: 2, state: "winner" });
	assert.deepEqual(heard, [], "a clear answer needs no one");

	// The next day's run finds it stopped and leaves it alone.
	assert.equal(await reviewExperiments(env, id, Date.now(), notify), 0);
	assert.equal((await configOf(id)).version, 2);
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
			{ id: "later", auto: "rollout", values: { later: true } },
		],
		...WINS,
	);
	// pace's broken split only asks for a look, and the channel is down; later still rolls out.
	await breakSplit(id, "pace");
	const failing = async () => {
		throw new Error("channel down");
	};
	assert.equal(await reviewExperiments(env, id, Date.now(), failing), 1);
	assert.equal(await statusOf(id, "later"), "stopped");
	assert.equal((await configOf(id)).values.later, true);
	assert.equal(await statusOf(id, "pace"), "running");
	assert.deepEqual(
		(await auditOf(id)).map((e) => [e.action, e.target]),
		[["experiment.rollout", "later"]],
		"a notice that failed isn't recorded, so the next run tries again",
	);
});

test(`${MAX_EXPERIMENTS} experiments stay within D1's 50 statements a run`, async () => {
	const experiments = Array.from({ length: MAX_EXPERIMENTS }, (_, i) => ({
		id: `exp${i}`,
		auto: "rollout",
		values: { [`k${i}`]: i },
	}));
	// The most a run does: every experiment read and judged, two rolled out and the other eight noticed.
	const worst = await game(experiments, ...WINS);
	for (const e of experiments.slice(2)) await breakSplit(worst, e.id);
	const counted = countingStatements();
	assert.equal(await reviewExperiments(counted.env, worst, Date.now()), MAX_EXPERIMENTS);
	assert.ok(counted.count() <= 50, `${counted.count()} statements`);

	// Ten winners at once: two a run, the rest wait for the next.
	const id = await game(experiments, ...WINS);
	const rolled: number[] = [];
	for (let run = 0; run < MAX_EXPERIMENTS && rolled.reduce((a, n) => a + n, 0) < MAX_EXPERIMENTS; run++) {
		const again = countingStatements();
		rolled.push(await reviewExperiments(again.env, id, Date.now()));
		assert.ok(again.count() <= 50, `${again.count()} statements`);
	}
	assert.deepEqual(rolled, [2, 2, 2, 2, 2]);
	assert.equal((await configOf(id)).version, 1 + MAX_EXPERIMENTS);
});

test("an automatic rollout keeps an audience-limited test's winner to that audience", async () => {
	const ios = { match: "all", conditions: [{ attr: "platform", op: "is", values: ["ios"] }] };
	const id = await game([{ id: "pace", auto: "rollout", audience: ios }], ...WINS);
	assert.equal(await reviewExperiments(env, id, Date.now()), 1);
	const config = (
		await api<{ version: number; values: Record<string, unknown>; rules: unknown[] }>(`/games/${id}/config`)
	).body;
	assert.deepEqual(config.values, { speed: 1 }, "the base values stay");
	assert.deepEqual(config.rules, [
		{ id: "exp:pace", name: "pace: fast", audience: ios, rollout: 100, values: { speed: 3 } },
	]);
	assert.equal(await statusOf(id), "stopped");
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
	const id = await game([{ id: "pace", auto: "rollout" }], ...WINS);
	const kv = flakyKv();
	await reviewExperiments(kv.env, id, Date.now());
	assert.deepEqual([(await configOf(id)).version, await statusOf(id)], [2, "stopped"], "D1 has the rollout");
	assert.deepEqual(
		(await auditOf(id)).map((e) => e.action),
		["experiment.rollout"],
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
	assert.deepEqual([healed.v, healed.experiments], [2, []]);
	await reviewExperiments(kv.env, id, Date.now());
	assert.equal(kv.state.puts, 1, "a live config in step with D1 isn't written again");
});
