// Source maps (src/sourcemaps.ts): kept per game, for members who analyse, and gone with the game.

import assert from "node:assert/strict";
import { test } from "node:test";
import { eraseProject } from "../../src/db.ts";
import { MAX_MAP_BYTES } from "../../src/sourcemaps.ts";
import { api, type Created, env, handle, type Refusal, useWorker } from "../worker.ts";

useWorker({ seed: true });

const map = { version: 3, sources: ["../src/boss.ts"], names: [], mappings: "AAAA" };
const newGame = async (name: string) =>
	(await api<Created>("/games", { method: "POST", body: { name } })).body as Created;
const put = (path: string, headers: Record<string, string>, body: string | ReadableStream) =>
	handle(
		new Request(`http://x/api${path}`, {
			method: "PUT",
			headers: { authorization: "Bearer s3cret", ...headers },
			body,
			// Node asks for this with a streamed body; its types leave it out.
			...({ duplex: "half" } as object),
		}),
		env,
	);

test("a source map is kept for its game, answered as it came, and replaced by the next one of that name", async () => {
	const { id } = await newGame("Maps");
	const path = `/games/${id}/maps/index-Ks-ZzjNn.js.map`;
	assert.equal((await api<Refusal>(path)).status, 404);
	assert.equal((await api(path, { method: "PUT", body: map, headers: { "content-length": "90" } })).status, 200);
	assert.deepEqual((await api(path)).body, map);
	assert.equal((await api<Refusal>("/games/A/maps/index-Ks-ZzjNn.js.map")).status, 404, "another game has none");
	const next = { ...map, sources: ["src/other.ts"] };
	await api(path, { method: "PUT", body: next, headers: { "content-length": "90" } });
	assert.deepEqual((await api(path)).body, next);
	const { keys } = await env.KEYS.list({ prefix: `map:${id}:` });
	assert.equal(keys.length, 1);
	const days = ((keys[0].expiration ?? 0) * 1000 - Date.now()) / 86400000;
	assert.ok(days > 89 && days < 91, `expires in ${days} days`);
});

test("what isn't a source map is refused, with the reason", async () => {
	for (const name of ["index.js", "..%2Fsecret.map", "a b.map", `${"x".repeat(200)}.map`]) {
		const res = await api<Refusal>(`/games/A/maps/${name}`, {
			method: "PUT",
			body: map,
			headers: { "content-length": "90" },
		});
		assert.equal(res.status, 400, name);
		assert.match(res.body.error, /file name/);
	}
	const path = "/games/A/maps/game.js.map";
	assert.equal((await put(path, { "content-length": "9" }, "not a map")).status, 400);
	assert.equal((await put(path, { "content-length": String(MAX_MAP_BYTES + 1) }, "{}")).status, 413);
	assert.equal((await put(path, {}, new Blob(["{}"]).stream())).status, 411, "its size isn't said");
	assert.equal((await api(path)).status, 404, "none of them was kept");
});

test("deleting a game deletes its source maps, and starting it afresh keeps them", async () => {
	const { id } = await newGame("Gone");
	const other = await newGame("Stays");
	for (const g of [id, other.id])
		for (const f of ["a.js.map", "b.js.map"])
			await api(`/games/${g}/maps/${f}`, { method: "PUT", body: map, headers: { "content-length": "90" } });
	const left = async (g: string) => (await env.KEYS.list({ prefix: `map:${g}:` })).keys.length;
	await eraseProject(env.DB, env.KEYS, id, { reset: true });
	assert.equal(await left(id), 2);
	assert.equal((await api(`/games/${id}`, { method: "DELETE", body: { confirm: "Gone" } })).status, 200);
	assert.equal(await left(id), 0);
	assert.equal(await left(other.id), 2);
});
