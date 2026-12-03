// Every authenticated route checks its action and hides games outside the caller's scope.
import assert from "node:assert/strict";
import { test } from "node:test";
import { can, hashPassword, type Role } from "../../src/auth.ts";
import { ROUTES, type Route } from "../../src/routes.ts";
import { api, env, useWorker } from "../worker.ts";

useWorker();
let nextUser = 0;
async function callAs(role: Role, games: string[], route: Route, game: string) {
	const id = `matrix-${++nextUser}`;
	const email = `${id}@example.test`;
	const password = "matrix password";
	const { hash, salt } = await hashPassword(password);
	await env.DB.prepare(
		"INSERT INTO users (id, email, name, role, games, pw_hash, pw_salt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
	)
		.bind(id, email, id, role, JSON.stringify(games), hash, salt)
		.run();
	const login = await api("/login", {
		method: "POST",
		token: null,
		body: { email, password },
		// Each new account signs in from a separate limiter bucket.
		headers: { "cf-connecting-ip": `198.51.100.${nextUser}`, "x-forwarded-for": `198.51.100.${nextUser}` },
	});
	assert.equal(login.status, 200);
	const cookie = login.headers.get("set-cookie")!.split(";")[0];
	const path = route.path.replace(/:([a-z_]+)/gi, (_, key: string) => (key === "game" ? game : "placeholder"));
	return api<{ error?: string }>(path, {
		method: route.method,
		token: null,
		headers: { cookie, origin: "http://x" },
		// Invalid bodies exercise permission checks without deleting games or loading demo data.
		body: route.method === "GET" ? undefined : { part: -1 },
	});
}

for (const route of ROUTES) {
	if (route.need === "public") continue;
	const need = route.need;
	for (const role of ["admin", "editor", "viewer"] as const) {
		test(`${role} ${route.method} ${route.path}`, async () => {
			const onA = await callAs(role, ["A"], route, "A");
			const onB = await callAs(role, ["A"], route, "B");
			if (route.path.includes(":game")) {
				assert.equal(onB.status, 404);
				assert.equal(onB.body.error, "No such game.");
			}
			const allowed = can({ kind: "user", id: "u", name: "u", role, games: ["A"], write: true }, need, "A");
			assert.ok(allowed ? onA.status !== 403 : onA.status === 403, `${onA.status}`);
			assert.ok(onA.status < 500, `${route.path} returned ${onA.status}`);
		});
	}
}
