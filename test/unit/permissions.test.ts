// Every authenticated route checks its action and hides games outside the caller's scope.
import assert from "node:assert/strict";
import { test } from "node:test";
import { can, hashPassword, type Principal, type Role, seesGame } from "../../src/auth.ts";
import { DEMO_ID } from "../../src/demo.ts";
import { canAddGames, canEditTemplates, canManageDeployment } from "../../src/roles.ts";
import { needsEveryGame, ROUTES, type Route, refusesTokens } from "../../src/routes.ts";
import { api, env, useWorker } from "../worker.ts";

useWorker();
let nextUser = 0;
async function callAs(
	role: Role | "read-only token" | "writable token",
	games: "*" | string[],
	route: Route,
	game: string,
	body?: Record<string, unknown>,
) {
	const id = `matrix-${++nextUser}`;
	const email = `${id}@example.test`;
	if (role === "read-only token" || role === "writable token") {
		const token = `mw_${id}_secret`;
		const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("hex");
		await env.DB.prepare(
			"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES (?, ?, ?, 'admin', ?, ?, 0)",
		)
			.bind(id, hash, id, JSON.stringify(games), role === "writable token" ? 1 : 0)
			.run();
		return callRoute(route, game, { token }, body);
	}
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
	return callRoute(route, game, { token: null, headers: { cookie, origin: "http://x" } }, body);
}

function callRoute(
	route: Route,
	game: string,
	auth: { token: string | null; headers?: Record<string, string> },
	body?: Record<string, unknown>,
) {
	const path = route.path.replace(/:([a-z_]+)/gi, (_, key: string) =>
		key === "game" ? game : key === "metric" ? "dau" : key === "fp" ? "0123456789abcdef" : "placeholder",
	);
	return api<{ error?: string }>(path, {
		method: route.method,
		...auth,
		// Invalid bodies exercise permission checks without deleting games or loading demo data.
		body: route.method === "GET" ? undefined : (body ?? { part: -1 }),
	});
}

for (const route of ROUTES) {
	if (route.need === "public") continue;
	const need = route.need;
	for (const role of ["owner", "admin", "editor", "viewer", "read-only token", "writable token"] as const) {
		test(`${role} ${route.method} ${route.path}`, async () => {
			const onA = await callAs(role, ["A"], route, "A");
			const onB = await callAs(role, ["A"], route, "B");
			const principal: Principal = {
				kind: role.endsWith("token") ? "api_token" : "user",
				id: "u",
				name: "u",
				role: role === "read-only token" || role === "writable token" ? "admin" : role,
				games: ["A"],
				write: role !== "read-only token",
			};
			if (route.path.includes(":game") && !seesGame(principal, "B")) {
				assert.equal(onB.status, 404);
				assert.equal(onB.body.error, "No such game.");
			}
			// These routes have no :game: creation needs all games, and demo writes target DEMO_ID.
			// The routes the API reference says refuse tokens (refusesTokens), held to what they do.
			const tokenRefused = principal.kind === "api_token" && refusesTokens(route);
			if (tokenRefused && route.path.startsWith("/users"))
				assert.equal(onA.body.error, "Manage members while signed in.");
			if (tokenRefused && route.path === "/games/:game/shares")
				assert.equal(onA.body.error, "Create share links while signed in.");
			if (tokenRefused && route.path.startsWith("/games/:game/alerts") && principal.write)
				assert.equal(
					onA.body.error,
					"Set up alerts while signed in: an alert reads what the member who set it up can see.",
				);
			if (tokenRefused && route.path.startsWith("/games/:game/reports") && principal.write)
				assert.equal(
					onA.body.error,
					"Set up reports while signed in: a report sends what the member who set it up can see.",
				);
			const allowed = tokenRefused
				? false
				: role === "read-only token"
					? need === "read"
					: route.method === "POST" && route.path === "/games"
						? canAddGames(principal)
						: route.method !== "GET" && route.path === "/templates/:template"
							? canEditTemplates(principal)
							: needsEveryGame(route)
								? canManageDeployment(principal)
								: can(principal, need, route.path === "/demo" ? DEMO_ID : "A");
			// Team handlers resolve these placeholder ids after the dispatcher grants access.
			// An error group with no events, and an experiment or a template that isn't there, also answer 404 once the
			// dispatcher has let the caller in.
			const missingTeamTarget = [
				"/users/:user",
				"/users/:user/reset",
				"/tokens/:token",
				"/games/:game/errors/:fp",
				"/games/:game/installs/:install",
				"/games/:game/maps/:file",
				"/games/:game/installs/:install/erase",
				"/games/:game/experiments/:experiment/rollout",
				"/games/:game/shares/:share",
				"/templates/:template",
				"/channels/:channel",
				"/status/notes/:note",
				"/status/notes/:note/resolve",
				"/channels/:channel/test",
				"/games/:game/alerts/:alert",
				"/games/:game/alerts/:alert/check",
				"/games/:game/alerts/:alert/mute",
				"/games/:game/reports/:report",
				"/games/:game/reports/:report/send",
				"/games/:game/reports/:report/preview",
				"/reports/:report",
				"/reports/:report/send",
				"/reports/:report/preview",
			].includes(route.path);
			assert.ok(
				allowed ? !(missingTeamTarget ? [401, 403] : [401, 403, 404]).includes(onA.status) : onA.status === 403,
				`${onA.status}`,
			);
			assert.ok(onA.status < 500, `${route.path} returned ${onA.status}`);
			if (role === "owner" && route.path.includes(":game")) {
				assert.ok(
					!(missingTeamTarget ? [401, 403] : [401, 403, 404]).includes(onB.status),
					`owner on B: ${onB.status}`,
				);
				assert.ok(onB.status < 500, `owner on B: ${onB.status}`);
			}
		});
	}
}

// A share link reads one dashboard: its game, that dashboard and the metrics it shows. Every other route refuses it.
const SHARE_READS = ["GET /me", "GET /games/:game", "GET /games/:game/dashboards", "GET /games/:game/metrics/:metric"];
let shareToken = "";
let shareCaller = 0;
async function shareLink() {
	if (shareToken) return shareToken;
	await api("/games/A/dashboards/matrix", { method: "PUT", body: { name: "Matrix", layout: [{ metric: "dau" }] } });
	const made = await api<{ link: string }>("/games/A/shares", { method: "POST", body: { dashboard: "matrix" } });
	shareToken = made.body.link.split("#/s/")[1];
	return shareToken;
}
for (const route of ROUTES) {
	if (route.need === "public") continue;
	test(`share link ${route.method} ${route.path}`, async () => {
		// Share requests are limited per address: each route's calls come from an address of their own.
		const from = `2001:db8:6:${(++shareCaller).toString(16)}::1`;
		const auth = {
			token: null,
			headers: { "x-maywind-share": await shareLink(), origin: "http://x", "cf-connecting-ip": from },
		};
		const onA = await callRoute(route, "A", auth);
		if (SHARE_READS.includes(`${route.method} ${route.path}`))
			assert.ok(![401, 403, 404].includes(onA.status), `${onA.status} ${onA.body.error}`);
		else assert.equal(onA.status, 403, onA.body.error);
		if (route.path.includes(":game")) assert.equal((await callRoute(route, "B", auth)).status, 404);
	});
}

for (const path of ["/demo", "/games"]) {
	test(`an admin limited to A cannot POST ${path}`, async () => {
		const route = ROUTES.find((r) => r.method === "POST" && r.path === path)!;
		const response = await callAs("admin", ["A"], route, "A", { name: "Refused", part: 0 });
		assert.equal(response.status, 403);
		if (path === "/games") assert.equal(response.body.error, "Only members with access to every game can add games.");
	});
}

// The API reference tells readers which routes refuse API tokens (refusesTokens): an owner's writable token, which
// every role check lets through, is refused exactly there and nowhere else.
test("an owner-role writable API token is refused exactly on the routes refusesTokens names", async () => {
	const secret = "mw_owner-everywhere_secret";
	const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))).toString("hex");
	await env.DB.prepare(
		"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES (?, ?, ?, 'owner', '*', 1, 0)",
	)
		.bind("owner-everywhere", hash, "owner-everywhere")
		.run();
	for (const route of ROUTES) {
		if (route.need === "public") continue;
		const reply = await callRoute(route, "A", { token: secret });
		const refused = reply.status === 403 && /while signed in/.test(reply.body.error ?? "");
		assert.equal(refused, refusesTokens(route), `${route.method} ${route.path}: ${reply.status} ${reply.body.error}`);
	}
});

test("an admin with access to every game can add a game", async () => {
	const route = ROUTES.find((r) => r.method === "POST" && r.path === "/games")!;
	assert.equal((await callAs("admin", "*", route, "A", { name: "Allowed" })).status, 201);
});

test("an admin scoped to A and demo gets through the demo permission check", async () => {
	const route = ROUTES.find((r) => r.method === "POST" && r.path === "/demo")!;
	const response = await callAs("admin", ["A", "demo"], route, "A");
	assert.equal(response.status, 400);
});

test("public routes receive matched params without an invented principal", async () => {
	const route: Route = {
		method: "POST",
		path: "/public-context/:token",
		need: "public",
		summary: "Exercise the public route context.",
		handler: async (c) => Response.json({ params: c.params, hasPrincipal: "p" in c, hasGame: "game" in c }),
	};
	ROUTES.push(route);
	try {
		const response = await api("/public-context/invitation", { method: "POST", token: null });
		assert.equal(response.status, 200);
		assert.deepEqual(response.body, { params: { token: "invitation" }, hasPrincipal: false, hasGame: false });
	} finally {
		ROUTES.splice(ROUTES.indexOf(route), 1);
	}
});

// A template's layout carries the event names, fields, segment and funnel ids of the game it was saved in, so only
// those who make dashboards (analyse) list templates: a viewer of one game must not read another game's names.
test("GET /templates needs analyse: an editor lists templates, a viewer and a read-only token are refused", async () => {
	const route = ROUTES.find((r) => r.method === "GET" && r.path === "/templates")!;
	assert.equal((await callAs("editor", ["A"], route, "A")).status, 200);
	for (const role of ["viewer", "read-only token"] as const) {
		const refused = await callAs(role, ["A"], route, "A");
		assert.deepEqual([refused.status, refused.body.error], [403, "Your role can't do that."], role);
	}
});

// R3-23: an owner's API token with writes already manages every game, so it may change templates too; without writes
// it may not.
test("an owner-role API token with writes edits templates; without writes it is refused", async () => {
	const token = async (id: string, write: boolean) => {
		const secret = `mw_${id}_secret`;
		const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))).toString("hex");
		await env.DB.prepare(
			"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES (?, ?, ?, 'owner', '[]', ?, 0)",
		)
			.bind(id, hash, id, write ? 1 : 0)
			.run();
		return secret;
	};
	const body = { name: "Owner token's", layout: [{ metric: "dau" }] };
	const writes = await api("/templates/owner_token", { method: "PUT", body, token: await token("owner-w", true) });
	assert.equal(writes.status, 200);
	const reads = await api("/templates/owner_token", { method: "PUT", body, token: await token("owner-r", false) });
	assert.equal(reads.status, 403);
	await api("/templates/owner_token", { method: "DELETE" });
});
