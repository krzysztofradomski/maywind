// Daily segment membership (src/jobs/members.ts): which saved segments each recently active install is in, so config
// rules and experiments can be for a saved segment. Read back through GET /v1/c, as a game would.

import assert from "node:assert/strict";
import { test } from "node:test";
import { append, type EventRow } from "../../src/db.ts";
import { refreshMembers } from "../../src/jobs/members.ts";
import { api, batch, type Created, env, now, post, type Served, send, useWorker } from "../worker.ts";

useWorker();

const DAY = 24 * 3600 * 1000;
const PAYERS = { match: "all", rules: [{ kind: "did", event: { type: "business" } }] };
const FANS = { match: "all", rules: [{ kind: "did", event: { type: "design", name: "fan:*" } }] };
const forSegment = (segment: string) => ({ match: "all", conditions: [{ segment }] });

// A game where install-pay1 bought today, install-free1 only played today, and install-lapsed bought 40 days ago and
// hasn't played since. Its config gives payers price 1 (everyone else 2).
async function payersGame(name: string, rules: unknown[] = []) {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name } })).body;
	const buy = { type: "business", name: "gems", status: undefined, value: 4.99, currency: "USD" };
	assert.equal((await post(batch({ key, install: "install-pay1" }, buy))).status, 204);
	assert.equal((await post(batch({ key, install: "install-free1" }))).status, 204);
	const then = now - 40 * DAY;
	const lapsed: EventRow = {
		install_id: "install-lapsed",
		session_id: "session-lapsed",
		platform: "windows",
		runtime: "browser",
		version: "1.0.0",
		type: "business",
		name: "gems",
		status: null,
		value: 4.99,
		item: null,
		currency: "USD",
		fields: null,
		detail: null,
		fp: null,
		country: null,
		ts: then,
		day: new Date(then).toISOString().slice(0, 10),
	};
	await append(env.DB, id, [lapsed]);
	for (const [segment, def] of [
		["payers", PAYERS],
		["fans", FANS],
	] as const)
		assert.equal(
			(await api(`/games/${id}/segments/${segment}`, { method: "PUT", body: { name: segment, def } })).status,
			200,
		);
	const payersPrice = { id: "payers_price", audience: forSegment("payers"), rollout: 100, values: { price: 1 } };
	const config = { values: { price: 2 }, rules: [payersPrice, ...rules] };
	assert.equal((await api(`/games/${id}/config`, { method: "PUT", body: config })).status, 200);
	const values = async (install: string) =>
		(await (await send(`/v1/c?k=${key}&i=${install}&p=windows`)).json<Served>()).values;
	return { id, key, values };
}

const members = async (id: string) =>
	(
		await env.DB.prepare(
			"SELECT segment, install_id FROM segment_members WHERE project_id = ? ORDER BY segment, install_id",
		)
			.bind(id)
			.all<{ segment: string; install_id: string }>()
	).results.map((r) => `${r.segment}:${r.install_id}`);

test("after refreshMembers a payer gets the payers rule", async () => {
	const { id, values } = await payersGame("Payers");
	assert.equal((await values("install-pay1")).price, 2, "before the first refresh nobody is in a segment");

	assert.equal(await refreshMembers(env, id), 1);
	assert.equal((await values("install-pay1")).price, 1);
	assert.equal((await values("install-free1")).price, 2);
	assert.deepEqual(
		await members(id),
		["payers:install-pay1"],
		"only installs active in the last 30 days, and only segments a live rule uses (not fans)",
	);
	assert.equal(await refreshMembers(env, id), 1, "a refresh replaces the rows, it doesn't add to them");
	assert.deepEqual(await members(id), ["payers:install-pay1"]);
	assert.deepEqual(await members("A"), [], "another game's membership is untouched");
});

test("a running experiment's audience is refreshed too", async () => {
	const { id, key } = await payersGame("Fans");
	await post(batch({ key, install: "install-fan1" }, { type: "design", name: "fan:club", status: undefined }));
	// An experiment for fans, as Task 3 will save it: written straight into the live document.
	const live = JSON.parse((await env.KEYS.get(`cfg:${id}`)) ?? "") as Record<string, unknown>;
	const variants = [
		{ name: "a", weight: 1, values: {} },
		{ name: "b", weight: 1, values: {} },
	];
	await env.KEYS.put(
		`cfg:${id}`,
		JSON.stringify({
			...live,
			experiments: [{ id: "fan_test", variants, audience: forSegment("fans"), traffic: 100 }],
		}),
	);
	assert.equal(await refreshMembers(env, id), 2);
	assert.deepEqual(await members(id), ["fans:install-fan1", "payers:install-pay1"]);
	const served = async (install: string) =>
		(await (await send(`/v1/c?k=${key}&i=${install}`)).json<Served>()).experiments.map((e) => e.id);
	assert.deepEqual(await served("install-fan1"), ["fan_test"]);
	assert.deepEqual(await served("install-pay1"), []);
});

test("a rule naming a deleted segment matches nobody", async () => {
	const gone = { id: "gone_gift", audience: forSegment("gone"), rollout: 100, values: { gift: true } };
	const { id, values } = await payersGame("Deleted", [gone]);
	await refreshMembers(env, id);
	assert.equal((await values("install-pay1")).price, 1);

	// Deleting the segment takes its members with it, without waiting for the next refresh.
	assert.equal((await api(`/games/${id}/segments/payers`, { method: "DELETE" })).status, 200);
	assert.equal((await values("install-pay1")).price, 2);
	assert.deepEqual(await members(id), []);

	// Rows left for a segment that no longer exists (written before it was deleted) go at the next refresh.
	await env.DB.prepare(
		"INSERT INTO segment_members (project_id, segment, install_id) VALUES (?, 'gone', 'install-pay1')",
	)
		.bind(id)
		.run();
	assert.equal((await values("install-pay1")).gift, true);
	assert.equal(await refreshMembers(env, id), 0);
	assert.deepEqual(await members(id), []);
	assert.deepEqual(await values("install-pay1"), { price: 2 });
});
