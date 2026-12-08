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
