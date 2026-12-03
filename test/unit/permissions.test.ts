// Every authenticated route checks its action and hides games outside the caller's scope.
import assert from "node:assert/strict";
import { test } from "node:test";
import { can, hashPassword, type Principal, type Role } from "../../src/auth.ts";
import { DEMO_ID } from "../../src/demo.ts";
import { canAddGames } from "../../src/roles.ts";
import { ROUTES, type Route } from "../../src/routes.ts";
import { api, env, useWorker } from "../worker.ts";

useWorker();
let nextUser = 0;
async function callAs(role: Role, games: "*" | string[], route: Route, game: string, body?: Record<string, unknown>) {
	const id = `matrix-${++nextUser}`;
	const email = `${id}@example.test`;
	const password = "matrix password";
	const { hash, salt } = await hashPassword(password);
	await env.DB.prepare(
		"INSERT INTO users (id, email, name, role, games, pw_hash, pw_salt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
	)
		.bind(id, email, id, role, games === "*" ? "*" : JSON.stringify(games), hash, salt)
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
		body: route.method === "GET" ? undefined : (body ?? { part: -1 }),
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
			const principal: Principal = { kind: "user", id: "u", name: "u", role, games: ["A"], write: true };
			// These routes have no :game: creation needs all games, and demo writes target DEMO_ID.
			const allowed =
				route.method === "POST" && route.path === "/games"
					? canAddGames(principal)
					: can(principal, need, route.path === "/demo" ? DEMO_ID : "A");
			assert.ok(allowed ? onA.status !== 403 : onA.status === 403, `${onA.status}`);
			assert.ok(onA.status < 500, `${route.path} returned ${onA.status}`);
		});
	}
}

for (const path of ["/demo", "/games"]) {
	test(`an admin limited to A cannot POST ${path}`, async () => {
		const route = ROUTES.find((r) => r.method === "POST" && r.path === path)!;
		const response = await callAs("admin", ["A"], route, "A", { name: "Refused", part: 0 });
		assert.equal(response.status, 403);
		if (path === "/games") assert.equal(response.body.error, "Only members with access to every game can add games.");
	});
}

test("an admin with access to every game can add a game", async () => {
	const route = ROUTES.find((r) => r.method === "POST" && r.path === "/games")!;
	assert.equal((await callAs("admin", "*", route, "A", { name: "Allowed" })).status, 201);
});
