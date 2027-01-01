// Remote config and A/B experiments (src/config.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Experiment } from "../../src/config.ts";
import {
	api,
	batch,
	type Created,
	call,
	env,
	handle,
	oneRow,
	post,
	type Refusal,
	type Served,
	send,
	useWorker,
} from "../worker.ts";

type Config = { version: number; values: Record<string, unknown>; history: { version: number; note: string | null }[] };
type Tested = Experiment & { results: { variant: string; installs: number; goal: { n: number; of: number } | null }[] };
const served = async (key: string) => (await send(`/v1/c?k=${key}`)).json<Served>();

useWorker({ seed: true });

test("remote config is versioned, guarded against overwrites, and served to the game by key", async () => {
	const empty = await served("pk_a");
	assert.deepEqual(empty, { v: 0, values: {}, experiments: [] });
	const v1 = await api<Config>("/games/A/config", {
		method: "PUT",
		body: { values: { speed: 1, title: "Hi" }, note: "first", expected_version: 0 },
	});
	assert.equal(v1.body.version, 1);
	const stale = await api<Refusal>("/games/A/config", {
		method: "PUT",
		body: { values: { speed: 2 }, expected_version: 0 },
	});
	assert.equal(stale.status, 400);
	assert.match(stale.body.error, /version 1/);
	assert.equal((await api("/games/A/config", { method: "PUT", body: { values: { "bad key": 1 } } })).status, 400);
	await api("/games/A/config", { method: "PUT", body: { values: { speed: 2, title: "Hi" }, expected_version: 1 } });
	const got = (await api<Config>("/games/A/config")).body;
	assert.equal(got.version, 2);
	assert.deepEqual(
		got.history.map((h) => h.version),
		[2, 1],
	);

	const res = await send("/v1/c?k=pk_a");
	assert.equal(res.headers.get("access-control-allow-origin"), "*");
	assert.deepEqual(await res.json(), { v: 2, values: { speed: 2, title: "Hi" }, experiments: [] });
	assert.deepEqual((await served("pk_b")).values, {}, "game B has its own config");
});

test("running experiments are published to the game and results are counted per variant", async () => {
	const exp = {
		id: "speed_test",
		name: "Speed",
		status: "running",
		goal: "shop:buy",
		variants: [
			{ name: "slow", weight: 1, values: { speed: 1 } },
			{ name: "fast", weight: 1, values: { speed: 3 } },
		],
	};
	assert.equal((await api("/games/A/experiments", { method: "PUT", body: exp })).status, 200);
	assert.equal(
		(await api("/games/A/experiments", { method: "PUT", body: { ...exp, variants: [exp.variants[0]] } })).status,
		400,
	);
	const live = await served("pk_a");
	assert.deepEqual(live.experiments, [{ id: "speed_test", variants: exp.variants }]);

	await post(
		batch({ install: "install-0001", session: "session-0002" }, { type: "design", name: "shop:buy", value: 5 }),
	);
	const { experiments } = (await api<{ experiments: Tested[] }>("/games/A/experiments")).body;
	const fast = experiments[0].results.find((r) => r.variant === "fast");
	assert.equal(fast?.installs, 1);
	assert.deepEqual(fast?.goal, { n: 1, of: 1 });

	await api("/games/A/experiments", { method: "PUT", body: { ...exp, status: "stopped" } });
	assert.deepEqual((await served("pk_a")).experiments, []);
});

test("a game runs at most ten experiments at once, the most one batch may report", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Many tests" } })).body;
	const exp = (n: number, status = "running") => ({
		id: `exp-${n}`,
		status,
		variants: [
			{ name: "a", weight: 1 },
			{ name: "b", weight: 1 },
		],
	});
	for (let n = 1; n <= 10; n++)
		assert.equal((await api(`/games/${id}/experiments`, { method: "PUT", body: exp(n) })).status, 200);
	const eleventh = await api<Refusal>(`/games/${id}/experiments`, { method: "PUT", body: exp(11) });
	assert.equal(eleventh.status, 400);
	assert.match(eleventh.body.error, /10 experiments.*Stop one/);
	assert.equal(
		(await api(`/games/${id}/experiments`, { method: "PUT", body: exp(11, "draft") })).status,
		200,
		"a draft is fine",
	);
	assert.equal(
		(await api(`/games/${id}/experiments`, { method: "PUT", body: exp(3) })).status,
		200,
		"saving one that already runs is fine",
	);
	const live = await served(key);
	assert.equal(live.experiments.length, 10);
	// What the SDK would report for all of them is a batch the Worker takes.
	const ab = Object.fromEntries(live.experiments.map((e) => [e.id, "a"]));
	assert.equal((await post(batch({ key, ab }))).status, 204);
});

test("deleting an experiment removes its assignments and stops publishing it", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "One test" } })).body;
	await api(`/games/${id}/experiments`, {
		method: "PUT",
		body: {
			id: "pace",
			status: "running",
			variants: [
				{ name: "a", weight: 1 },
				{ name: "b", weight: 1 },
			],
		},
	});
	await post(batch({ key, ab: { pace: "a" } }));
	const left = async () =>
		(
			await oneRow<{ n: number }>(
				"SELECT (SELECT COUNT(*) FROM assignments WHERE project_id = ?1) + (SELECT COUNT(*) FROM experiments WHERE project_id = ?1) AS n",
				id,
			)
		).n;
	assert.equal(await left(), 2);
	assert.equal((await api(`/games/${id}/experiments/pace`, { method: "DELETE" })).status, 200);
	assert.equal(await left(), 0);
	assert.deepEqual((await served(key)).experiments, []);
});

test("config and experiment input is checked, and each refusal says what to fix", async () => {
	const { id } = (await api<Created>("/games", { method: "POST", body: { name: "Checks" } })).body;
	const config = async (values: unknown) =>
		(await api<Refusal>(`/games/${id}/config`, { method: "PUT", body: { values } })).body.error;
	assert.match(await config([1, 2]), /object of key\/value pairs/);
	assert.match(await config(null), /object of key\/value pairs/);
	assert.match(await config({ "two words": 1 }), /Bad config key "two words"/);
	assert.match(await config({ big: "x".repeat(33000) }), /larger than 32 KB/);
	const noted = (
		await api<Config>(`/games/${id}/config`, { method: "PUT", body: { values: { a: 1 }, note: "n".repeat(500) } })
	).body;
	assert.equal(noted.history[0].note?.length, 200, "a long note is cut, not refused");

	const two = [
		{ name: "a", weight: 1 },
		{ name: "b", weight: 1 },
	];
	// The refusal's message, or undefined when the experiment was saved.
	const experiment = async (over: Record<string, unknown>) =>
		(
			await api<Partial<Refusal>>(`/games/${id}/experiments`, {
				method: "PUT",
				body: { id: "exp", variants: two, ...over },
			})
		).body.error ?? "";
	assert.match(await experiment({ id: "has space" }), /Experiment id uses/);
	assert.match(await experiment({ status: "paused" }), /draft, running or stopped/);
	assert.match(await experiment({ goal: "not a name!" }), /Goal must be a custom event name/);
	assert.match(await experiment({ variants: [two[0]] }), /2 to 6 variants/);
	assert.match(await experiment({ variants: [two[0], two[0]] }), /both named "a"/);
	assert.match(await experiment({ variants: [two[0], { name: "b", weight: 0 }] }), /"b" needs a weight above 0/);
	assert.match(await experiment({ variants: [two[0], { name: "b!", weight: 1 }] }), /Variant names use/);
	assert.match(
		await experiment({ variants: [two[0], { name: "b", weight: 1, values: { "bad key": 1 } }] }),
		/Bad config key/,
	);
	assert.match(await experiment({ variants: [two[0], null] }), /Variant names use/);
	assert.equal(await experiment({ goal: "shop:*" }), "", "a prefix goal is fine");
	const saved = (await api<{ experiments: Tested[] }>(`/games/${id}/experiments`)).body.experiments[0];
	assert.deepEqual(
		[saved.status, saved.name, saved.goal, saved.started_at],
		["draft", "exp", "shop:*", null],
		"defaults: a draft named after its id",
	);

	const tune = async (args: Record<string, unknown>) =>
		(await call("update_game_config", { game: id, ...args })).content[0].text;
	assert.match(await tune({ expected_version: 1, set: "wind=1" }), /"set" must be an object/);
	assert.match(await tune({ expected_version: 1, remove: "wind" }), /"set" must be an object/);
	assert.match(await tune({ expected_version: 1 }), /Nothing to change/);
	assert.match(await tune({ expected_version: 1, set: { "bad key": 1 } }), /Bad config key/);
});

test("rules are published with a version, kept when a publish leaves them out, and checked", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Rules" } })).body;
	type WithRules = Config & { rules: { id: string; rollout: number }[] };
	// A version stored before rules existed has none.
	await env.DB.prepare("INSERT INTO configs (project_id, version, json, published_at) VALUES (?, 1, '{\"a\":1}', 0)")
		.bind(id)
		.run();
	assert.deepEqual((await api<WithRules>(`/games/${id}/config`)).body.rules, []);

	const rules = [{ id: "half", rollout: 50, audience: null, values: { a: 2 } }];
	const v2 = await api<WithRules>(`/games/${id}/config`, {
		method: "PUT",
		body: { values: { a: 1 }, rules, expected_version: 1 },
	});
	assert.equal(v2.status, 200);
	assert.deepEqual(v2.body.rules, [{ id: "half", name: "half", audience: null, rollout: 50, values: { a: 2 } }]);
	const v3 = await api<WithRules>(`/games/${id}/config`, { method: "PUT", body: { values: { a: 5 } } });
	assert.deepEqual(
		v3.body.rules.map((r) => r.id),
		["half"],
		"a publish without rules keeps the current ones",
	);
	const tuned = await call("update_game_config", { game: id, expected_version: 3, set: { a: 6 } });
	assert.equal(tuned.isError, undefined);
	assert.deepEqual(
		(await api<WithRules>(`/games/${id}/config`)).body.rules.map((r) => r.id),
		["half"],
		"so does a change of values over MCP",
	);
	const live = JSON.parse((await env.KEYS.get(`cfg:${id}`)) ?? "") as { v: number; rules: unknown[] };
	assert.deepEqual([live.v, live.rules.length], [4, 1]);
	const cleared = await api<WithRules>(`/games/${id}/config`, { method: "PUT", body: { values: { a: 6 }, rules: [] } });
	assert.deepEqual(cleared.body.rules, []);
	assert.deepEqual(await served(key), { v: 5, values: { a: 6 }, experiments: [] });

	const bad = await api<Refusal>(`/games/${id}/config`, {
		method: "PUT",
		body: { values: { a: 1 }, rules: [{ id: "r", rollout: 101, audience: null, values: {} }] },
	});
	assert.equal(bad.status, 400);
	assert.match(bad.body.error, /whole number from 0 to 100/);
	assert.equal((await api(`/games/${id}/config`, { method: "PUT", body: { values: {}, rules: "all" } })).status, 400);
	assert.equal((await api<Config>(`/games/${id}/config`)).body.version, 5, "a refused publish writes nothing");
});

test("an experiment saves its audience and traffic, and refuses a bad one with a 400", async () => {
	const exp = {
		id: "aud_test",
		status: "draft",
		variants: [
			{ name: "a", weight: 1, values: {} },
			{ name: "b", weight: 1, values: {} },
		],
	};
	const audience = { match: "all", conditions: [{ attr: "platform", op: "is", values: ["ios"] }] };
	const save = (body: object) =>
		api<{ experiments: Experiment[] } & Refusal>("/games/A/experiments", { method: "PUT", body });
	const plain = await save(exp);
	assert.equal(plain.status, 200);
	assert.deepEqual([plain.body.experiments[0].audience, plain.body.experiments[0].traffic], [null, 100]);
	const targeted = await save({ ...exp, audience, traffic: 25 });
	assert.deepEqual([targeted.body.experiments[0].audience, targeted.body.experiments[0].traffic], [audience, 25]);
	for (const traffic of [0, 101, 12.5, "50", null])
		assert.equal((await save({ ...exp, traffic })).status, 400, String(traffic));
	assert.match((await save({ ...exp, traffic: 0 })).body.error, /Stop the experiment instead/);
	assert.equal((await save({ ...exp, audience: { match: "most", conditions: [] } })).status, 400);
	// Omitted fields keep what is saved.
	assert.equal((await save(exp)).body.experiments[0].traffic, 25);
});

test("audience and traffic are fixed once an experiment starts, so the people in it never change", async () => {
	const exp = {
		id: "locked",
		variants: [
			{ name: "a", weight: 1, values: {} },
			{ name: "b", weight: 1, values: {} },
		],
		traffic: 50,
	};
	const save = (body: object) => api<Refusal>("/games/A/experiments", { method: "PUT", body });
	assert.equal((await save({ ...exp, status: "running" })).status, 200);
	assert.equal((await save({ ...exp, status: "running", traffic: 50 })).status, 200); // unchanged is fine
	const moved = await save({ ...exp, status: "running", traffic: 80 });
	assert.equal(moved.status, 400);
	assert.match(moved.body.error, /draft/);
	assert.equal((await save({ ...exp, status: "stopped", traffic: 80 })).status, 400);
	const audience = { match: "any", conditions: [{ attr: "country", op: "is", values: ["PL"] }] };
	assert.equal((await save({ ...exp, status: "running", audience })).status, 400);
	assert.equal((await save({ ...exp, status: "stopped" })).status, 200);
});

// --- rolling out a winner

type Rule = { id: string; name: string; audience: unknown; rollout: number; values: Record<string, unknown> };
type Rolled = { config: number; experiment: Experiment };
const pace = {
	id: "pace",
	name: "Pace",
	status: "running",
	variants: [
		{ name: "slow", weight: 1, values: { speed: 1 } },
		{ name: "fast", weight: 1, values: { speed: 3, bonus: true } },
	],
};
// A new game at config version 1 ({ speed: 1, title: "Hi" }, with `rules`) running the pace test.
async function racing(rules: unknown[] = []) {
	const game = (await api<Created>("/games", { method: "POST", body: { name: "Rollout" } })).body;
	await api(`/games/${game.id}/config`, {
		method: "PUT",
		body: { values: { speed: 1, title: "Hi" }, rules, expected_version: 0 },
	});
	assert.equal((await api(`/games/${game.id}/experiments`, { method: "PUT", body: pace })).status, 200);
	return game;
}
const rollout = (game: string, body: Record<string, unknown>, experiment = "pace") =>
	api<Rolled & Refusal>(`/games/${game}/experiments/${experiment}/rollout`, { method: "POST", body });
const configOf = async (game: string) => (await api<Config & { rules: Rule[] }>(`/games/${game}/config`)).body;
const statusOf = async (game: string, experiment = "pace") =>
	(await oneRow<{ status: string }>("SELECT status FROM experiments WHERE project_id = ? AND id = ?", game, experiment))
		.status;

test("rollout at 100% publishes the variant's values and stops the experiment", async () => {
	const { id, key } = await racing();
	const done = await rollout(id, { variant: "fast", percent: 100, expected_version: 1 });
	assert.equal(done.status, 200, done.body.error);
	assert.equal(done.body.config, 2);
	assert.equal(done.body.experiment.status, "stopped");
	assert.ok(done.body.experiment.stopped_at);
	assert.deepEqual(await served(key), { v: 2, values: { speed: 3, title: "Hi", bonus: true }, experiments: [] });
	assert.match((await configOf(id)).history[0].note ?? "", /fast/);
	const logged = await oneRow<{ target: string; detail: string }>(
		"SELECT target, detail FROM audit WHERE game = ? AND action = 'experiment.rollout'",
		id,
	);
	assert.equal(logged.target, "pace");
	assert.match(logged.detail, /"percent":100/);

	// Each refusal says what to fix, never a 500, and writes nothing.
	const refused = async (body: Record<string, unknown>, experiment = "pace") => {
		const res = await rollout(id, { variant: "fast", percent: 100, expected_version: 2, ...body }, experiment);
		return [res.status, res.body.error] as const;
	};
	const [missing, missingText] = await refused({}, "no_such_test");
	assert.equal(missing, 404);
	assert.match(missingText, /No experiment "no_such_test"/);
	const [unknown, unknownText] = await refused({ variant: "faster" });
	assert.equal(unknown, 400);
	assert.match(unknownText, /slow, fast/);
	for (const percent of [0, 101, 12.5, "50", null])
		assert.equal((await refused({ percent }))[0], 400, `percent ${String(percent)}`);
	assert.match((await refused({ expected_version: "2" }))[1], /expected_version/);
	await api(`/games/${id}/experiments`, { method: "PUT", body: { ...pace, id: "later", status: "draft" } });
	assert.match((await refused({}, "later"))[1], /has not run/);
	assert.equal((await configOf(id)).version, 2, "a refused rollout writes nothing");

	// An experiment id may hold a slash: the address still ends in /rollout.
	await api(`/games/${id}/experiments`, { method: "PUT", body: { ...pace, id: "menu/pace" } });
	const slashed = await rollout(id, { variant: "slow", percent: 100, expected_version: 2 }, "menu/pace");
	assert.deepEqual([slashed.status, slashed.body.experiment.id, slashed.body.config], [200, "menu/pace", 3]);
});

test("rollout at 20% adds a rule", async () => {
	const ios = { id: "ios", name: "iOS", audience: null, rollout: 100, values: { title: "Hey" } };
	const { id, key } = await racing([ios]);
	const done = await rollout(id, { variant: "fast", percent: 20, expected_version: 1 });
	assert.equal(done.status, 200, done.body.error);
	assert.equal(done.body.experiment.status, "stopped");
	const after = await configOf(id);
	assert.deepEqual(after.values, { speed: 1, title: "Hi" }, "the base values stay");
	assert.deepEqual(after.rules, [
		ios,
		{ id: "exp:pace", name: "Pace: fast", audience: null, rollout: 20, values: { speed: 3, bonus: true } },
	]);
	assert.deepEqual((await served(key)).experiments, []);

	// Rolling the same winner out further replaces its rule; at 100% it moves into the base values and the rule goes.
	await rollout(id, { variant: "fast", percent: 50, expected_version: 2 });
	assert.deepEqual(
		(await configOf(id)).rules.map((r) => [r.id, r.rollout]),
		[
			["ios", 100],
			["exp:pace", 50],
		],
	);
	await rollout(id, { variant: "fast", percent: 100, expected_version: 3 });
	const all = await configOf(id);
	assert.deepEqual([all.version, all.values, all.rules], [4, { speed: 3, title: "Hi", bonus: true }, [ios]]);

	// A config holds 20 rules: a full one refuses a new rule, and says how to make room.
	const full = await racing(Array.from({ length: 20 }, (_, i) => ({ ...ios, id: `r${i}` })));
	const refused = await rollout(full.id, { variant: "fast", percent: 20, expected_version: 1 });
	assert.equal(refused.status, 400);
	assert.match(refused.body.error, /20 rules/);
	assert.equal(await statusOf(full.id), "running");
	// The rule's id is exp: and the experiment's, at most 64 characters: a longer one goes out only at 100%.
	const long = "x".repeat(62);
	await api(`/games/${full.id}/experiments`, { method: "PUT", body: { ...pace, id: long } });
	const tooLong = await rollout(full.id, { variant: "fast", percent: 20, expected_version: 1 }, long);
	assert.equal(tooLong.status, 400);
	assert.match(tooLong.body.error, /100%/);
});

// The bindings with a KV that records each key written, and fails every write when `failing` is set.
function recordingKv(failing = false) {
	const puts: string[] = [];
	const KEYS = new Proxy(env.KEYS, {
		get(target, name) {
			if (name === "put")
				return (k: string, v: string) => {
					puts.push(k);
					if (failing) throw new Error("429 Too Many Requests");
					return target.put(k, v);
				};
			const value: unknown = Reflect.get(target, name);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return { env: { ...env, KEYS }, puts };
}
const rolloutWith = (bindings: Env, game: string, body: Record<string, unknown>) =>
	handle(
		new Request(`http://x/api/games/${game}/experiments/pace/rollout`, {
			method: "POST",
			body: JSON.stringify(body),
			headers: { authorization: "Bearer s3cret" },
		}),
		bindings,
	);

// KV takes one write a second per key: a rollout writes the live config once, after the new config and the stop are
// in D1 together. A failed write leaves D1 right, and the same request again (or the daily review) republishes.
test("a rollout writes the live config once, and a failed write is put right by a retry", async () => {
	for (const percent of [100, 20]) {
		const { id, key } = await racing();
		const kv = recordingKv();
		const done = await rolloutWith(kv.env, id, { variant: "fast", percent, expected_version: 1 });
		assert.equal(done.status, 200);
		assert.equal(kv.puts.length, 1, `KV writes at ${percent}%`);
		assert.deepEqual([(await served(key)).v, (await served(key)).experiments], [2, []]);
	}

	const { id, key } = await racing();
	const down = recordingKv(true);
	const failed = await rolloutWith(down.env, id, { variant: "fast", percent: 100, expected_version: 1 });
	assert.equal(failed.status, 500);
	assert.deepEqual([(await configOf(id)).version, await statusOf(id)], [2, "stopped"], "D1 has both");
	assert.deepEqual(
		(await served(key)).experiments.map((e) => e.id),
		["pace"],
		"KV still serves the test",
	);
	const retried = await rollout(id, { variant: "fast", percent: 100, expected_version: 2 });
	assert.equal(retried.status, 200, retried.body.error);
	assert.equal(retried.body.config, 2, "nothing new to publish");
	assert.deepEqual(await served(key), { v: 2, values: { speed: 3, title: "Hi", bonus: true }, experiments: [] });
});

test("a rollout whose stop fails publishes nothing, and a retry publishes once", async () => {
	const { id, key } = await racing();
	// Stopping the experiment fails when D1 runs it: the new config is in the same batch, so it is rolled back too.
	const DB = new Proxy(env.DB, {
		get(target, name) {
			if (name === "prepare")
				return (sql: string) =>
					target.prepare(
						sql.startsWith("UPDATE experiments") ? "UPDATE experiments SET status = ?1 WHERE no_such = ?2 AND ?3" : sql,
					);
			const value: unknown = Reflect.get(target, name);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	const body = { variant: "fast", percent: 20, expected_version: 1 };
	const failed = await handle(
		new Request(`http://x/api/games/${id}/experiments/pace/rollout`, {
			method: "POST",
			body: JSON.stringify(body),
			headers: { authorization: "Bearer s3cret" },
		}),
		{ ...env, DB },
	);
	assert.equal(failed.status, 500);
	assert.deepEqual([(await configOf(id)).version, await statusOf(id)], [1, "running"], "neither landed");

	// The same request again publishes once and stops the experiment.
	const retried = await rollout(id, body);
	assert.equal(retried.status, 200, retried.body.error);
	assert.deepEqual([retried.body.config, retried.body.experiment.status], [2, "stopped"]);
	const after = await configOf(id);
	assert.deepEqual(
		after.history.map((h) => h.version),
		[2, 1],
		"no second version",
	);
	assert.equal(after.rules.length, 1);
	assert.deepEqual((await served(key)).experiments, []);
	assert.equal((await rollout(id, body)).body.config, 2, "and again: still nothing to publish");
});

test("a rollout below 100% carries the experiment's audience; at 100% it joins the base values", async () => {
	const ios = { match: "all", conditions: [{ attr: "platform", op: "is", values: ["ios"] }] };
	const { id } = await racing();
	await api(`/games/${id}/experiments`, { method: "PUT", body: { ...pace, id: "ios_pace", audience: ios } });
	const part = await rollout(id, { variant: "fast", percent: 20, expected_version: 1 }, "ios_pace");
	assert.equal(part.status, 200, part.body.error);
	assert.deepEqual((await configOf(id)).rules, [
		{ id: "exp:ios_pace", name: "Pace: fast", audience: ios, rollout: 20, values: { speed: 3, bonus: true } },
	]);
	assert.equal(
		(await rollout(id, { variant: "fast", percent: 20, expected_version: 2 }, "ios_pace")).body.config,
		2,
		"the same rollout again publishes nothing",
	);
	const all = await rollout(id, { variant: "fast", percent: 100, expected_version: 2 }, "ios_pace");
	assert.equal(all.status, 200, all.body.error);
	const after = await configOf(id);
	assert.deepEqual([after.values, after.rules], [{ speed: 3, title: "Hi", bonus: true }, []]);
});

test("a stale expected_version is refused with the current one", async () => {
	const { id } = await racing();
	await api(`/games/${id}/config`, { method: "PUT", body: { values: { speed: 2, title: "Hi" }, expected_version: 1 } });
	const stale = await rollout(id, { variant: "fast", percent: 100, expected_version: 1 });
	// The same answer a stale publish gets on PUT /config.
	assert.equal(stale.status, 400);
	assert.match(stale.body.error, /version 2/);
	assert.deepEqual([(await configOf(id)).version, await statusOf(id)], [2, "running"]);
});

// --- an experiment's plan

test("an experiment saves its plan, checks it, and only changes what happens on its own once it runs", async () => {
	const { id } = (await api<Created>("/games", { method: "POST", body: { name: "Plans" } })).body;
	type Planned = Experiment & { plan: unknown };
	const save = (body: Record<string, unknown>) =>
		api<{ experiments: Planned[] } & Refusal>(`/games/${id}/experiments`, {
			method: "PUT",
			body: { id: "plan_test", variants: pace.variants, ...body },
		});
	const plan = { primary: "d7", mde: 0.05, auto: "stop" };
	assert.equal((await save({})).body.experiments[0].plan, null, "no plan until one is saved");
	assert.deepEqual((await save({ plan })).body.experiments[0].plan, plan);
	assert.deepEqual((await save({})).body.experiments[0].plan, plan, "left out, it keeps the saved one");
	for (const bad of [
		"d1",
		{ ...plan, primary: "dau" },
		{ ...plan, mde: 0 },
		{ ...plan, mde: 1.5 },
		{ ...plan, mde: "0.1" },
		{ ...plan, auto: "maybe" },
		{ primary: "d1" },
	])
		assert.equal((await save({ plan: bad })).status, 400, JSON.stringify(bad));
	assert.match((await save({ plan: { ...plan, primary: "dau" } })).body.error, /d1, d7/);
	assert.match((await save({ plan: { ...plan, primary: "goal" } })).body.error, /goal/);
	assert.equal((await save({ plan: { ...plan, primary: "goal" }, goal: "shop:buy" })).status, 200);

	assert.equal((await save({ plan, status: "running" })).status, 200);
	const auto = await save({ plan: { ...plan, auto: "rollout" }, status: "running" });
	assert.equal(auto.status, 200, auto.body.error);
	assert.deepEqual(auto.body.experiments[0].plan, { ...plan, auto: "rollout" });
	const moved = await save({ plan: { ...plan, mde: 0.2, auto: "rollout" }, status: "running" });
	assert.equal(moved.status, 400);
	assert.match(moved.body.error, /draft/);

	// One that started without a plan is judged by the default one: saving that plan, with auto, is no change.
	await save({ id: "unplanned", status: "running" });
	const adopted = await save({ id: "unplanned", status: "running", plan: { primary: "d1", mde: 0.1, auto: "stop" } });
	assert.equal(adopted.status, 200, adopted.body.error);
	assert.equal(
		(await save({ id: "unplanned", status: "running", plan: { primary: "d7", mde: 0.1, auto: "stop" } })).status,
		400,
	);
});

test("the goal, variants and weights are fixed once an experiment starts", async () => {
	const { id } = (await api<Created>("/games", { method: "POST", body: { name: "Fixed" } })).body;
	const exp = { id: "fixed", goal: "shop:buy", variants: pace.variants };
	const save = (body: Record<string, unknown>) =>
		api<Refusal>(`/games/${id}/experiments`, { method: "PUT", body: { ...exp, ...body } });
	// A draft may change anything.
	assert.equal((await save({ goal: "shop:sell" })).status, 200);
	assert.equal((await save({ status: "running" })).status, 200);
	assert.equal((await save({ status: "running" })).status, 200, "unchanged is fine");
	const [slow, fast] = pace.variants;
	for (const [what, change] of [
		["goal", { goal: "shop:sell" }],
		["no goal", { goal: null }],
		["a weight", { variants: [slow, { ...fast, weight: 2 }] }],
		["a variant more", { variants: [slow, fast, { name: "faster", weight: 1, values: {} }] }],
		["a renamed variant", { variants: [slow, { ...fast, name: "quick" }] }],
		["the order", { variants: [fast, slow] }],
	] as const)
		for (const status of ["running", "stopped"]) {
			const refused = await save({ status, ...change });
			assert.equal(refused.status, 400, `${what} while ${status}`);
			assert.match(refused.body.error, /goal and variants .* only while .* draft/, what);
		}
	assert.equal(await statusOf(id, "fixed"), "running", "a refusal writes nothing");
	assert.equal((await save({ status: "stopped" })).status, 200);
});

test("a game lists its config versions and experiments by day, newest first, for its charts to mark", async () => {
	type Listed = { changes?: { day: string; label: string; note: string }[] };
	const made = (await api<Created>("/games", { method: "POST", body: { name: "Marked" } })).body;
	const game = `/games/${made.id}`;
	assert.deepEqual((await api<Listed>(game)).body.changes, []);
	await api(`${game}/config`, { method: "PUT", body: { values: { speed: 1 }, note: "<b>Slower</b> start" } });
	await api(`${game}/config`, { method: "PUT", body: { values: { speed: 2 } } });
	const variants = [
		{ name: "control", weight: 1, values: {} },
		{ name: "fast", weight: 1, values: { speed: 3 } },
	];
	await api(`${game}/experiments`, { method: "PUT", body: { id: "pace", name: "Pace", status: "running", variants } });
	await api(`${game}/experiments`, {
		method: "PUT",
		body: { id: "idea", name: "Only a draft", status: "draft", variants },
	});
	await api(`${game}/experiments`, { method: "PUT", body: { id: "pace", name: "Pace", status: "stopped", variants } });
	const at = (day: string) => Date.parse(`${day}T23:59:00Z`);
	await env.DB.batch([
		env.DB.prepare("UPDATE configs SET published_at = ? WHERE project_id = ? AND version = 1").bind(
			at("2026-11-01"),
			made.id,
		),
		env.DB.prepare("UPDATE configs SET published_at = ? WHERE project_id = ? AND version = 2").bind(
			at("2026-11-04"),
			made.id,
		),
		env.DB.prepare("UPDATE experiments SET started_at = ?, stopped_at = ? WHERE project_id = ? AND id = 'pace'").bind(
			at("2026-11-02"),
			at("2026-11-03"),
			made.id,
		),
	]);
	assert.deepEqual((await api<Listed>(game)).body.changes, [
		{ day: "2026-11-04", label: "config 2", note: "Config version 2" },
		{ day: "2026-11-03", label: "test stopped", note: "Experiment stopped: Pace" },
		{ day: "2026-11-02", label: "test started", note: "Experiment started: Pace" },
		{ day: "2026-11-01", label: "config 1", note: "Config version 1: <b>Slower</b> start" },
	]);
});
