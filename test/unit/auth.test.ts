import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import { describe, test } from "node:test";
import {
	type Action,
	authenticate,
	authenticateShare,
	can,
	checkPassword,
	DUMMY_HASH,
	DUMMY_SALT,
	hashPassword,
	knownBrowser,
	knownBrowserCookie,
	type Principal,
	parseGames,
	type Role,
	SHARE_HEADER,
	seesGame,
	sessionResponse,
	sessionValue,
	signIn,
	userSession,
} from "../../src/auth.ts";
import { can as pureCan, seesGame as pureSeesGame } from "../../src/roles.ts";
import { api, env, handle, oneRow, send, useWorker } from "../worker.ts";

const p = (role: Role, games: "*" | string[] = "*", write = true): Principal => ({
	kind: "user",
	id: "u",
	name: "u",
	role,
	games,
	write,
});

test("a password checks against its own hash and not another", async () => {
	const { hash, salt } = await hashPassword("correct horse battery");
	assert.equal(await checkPassword("correct horse battery", hash, salt), true);
	assert.equal(await checkPassword("correct horse batterz", hash, salt), false);
});

test("passwords use PBKDF2 SHA-256 with 100,000 iterations and a 16-byte hex salt", async () => {
	const salt = "000102030405060708090a0b0c0d0e0f";
	const password = "pässword 🔑";
	const expected = pbkdf2Sync(password, Buffer.from(salt, "hex"), 100_000, 32, "sha256").toString("hex");
	assert.deepEqual(await hashPassword(password, salt), { hash: expected, salt, iter: 100_000 });
	const first = await hashPassword(password);
	const second = await hashPassword(password);
	assert.match(first.salt, /^[0-9a-f]{32}$/);
	assert.match(first.hash, /^[0-9a-f]{64}$/);
	assert.notEqual(first.salt, second.salt);
	assert.notEqual(first.hash, second.hash);
	assert.equal(await checkPassword(password, first.hash, second.salt), false);
});

test("a password counts the same however its accents are typed", async () => {
	const composed = "p\u00e4ssword long enough";
	const decomposed = "pa\u0308ssword long enough";
	assert.notEqual(composed, decomposed);
	const { hash, salt } = await hashPassword(composed);
	assert.equal(await checkPassword(decomposed, hash, salt), true);
	const other = await hashPassword(decomposed);
	assert.equal(await checkPassword(composed, other.hash, other.salt), true);
});

test("a stored iteration count is used, and no count means 100,000", async () => {
	const salt = "000102030405060708090a0b0c0d0e0f";
	const fewer = await hashPassword("some password", salt, 1_000);
	assert.equal(fewer.iter, 1_000);
	assert.equal(fewer.hash, pbkdf2Sync("some password", Buffer.from(salt, "hex"), 1_000, 32, "sha256").toString("hex"));
	assert.equal(await checkPassword("some password", fewer.hash, salt, 1_000), true);
	assert.equal(await checkPassword("some password", fewer.hash, salt, null), false);
	const usual = await hashPassword("some password", salt);
	assert.equal(await checkPassword("some password", usual.hash, salt, null), true);
	assert.equal(await checkPassword("some password", usual.hash, salt), true);
});

test("malformed password storage does not authenticate", async () => {
	const { hash, salt } = await hashPassword("");
	assert.equal(await checkPassword("", hash, salt), true);
	for (const bad of ["", "zz".repeat(16), "00".repeat(15), "00".repeat(17)]) {
		assert.equal(await checkPassword("", hash, bad), false);
		await assert.rejects(hashPassword("", bad), /salt/i);
	}
	for (const bad of ["", "g".repeat(64), hash.slice(2), `${hash}00`])
		assert.equal(await checkPassword("", bad, salt), false);
});

test("the role matrix", () => {
	assert.equal(can, pureCan);
	assert.equal(seesGame, pureSeesGame);
	const allowed: Record<Action, readonly Role[]> = {
		read: ["owner", "admin", "editor", "viewer"],
		analyse: ["owner", "admin", "editor"],
		tune: ["owner", "admin", "editor"],
		manage_games: ["owner", "admin"],
		manage_team: ["owner", "admin"],
	} as const;
	for (const role of ["owner", "admin", "editor", "viewer"] as const) {
		for (const action of ["read", "analyse", "tune", "manage_games", "manage_team"] as const) {
			const permitted = allowed[action].some((r) => r === role);
			assert.equal(can(p(role), action, "A"), permitted);
			assert.equal(can(p(role, ["A"]), action, "B"), role === "owner");
			assert.equal(can(p(role, []), action), permitted, "unscoped calls ignore game visibility");
			assert.equal(can(p(role, "*", false), action, "A"), action === "read");
			assert.equal(can(p(role, [], false), action), action === "read");
		}
	}
});

test("game visibility uses exact ids, with an owner override", () => {
	assert.equal(seesGame(p("viewer"), "B"), true);
	assert.equal(seesGame(p("admin", ["A"]), "A"), true);
	assert.equal(seesGame(p("admin", ["A"]), "B"), false);
	assert.equal(seesGame(p("editor", ["A"]), "a"), false);
	assert.equal(seesGame(p("viewer", []), "A"), false);
	assert.equal(seesGame(p("owner", []), "B"), true);
	assert.equal(can(p("admin", ["A"]), "read", ""), false);
});

describe("account storage", () => {
	useWorker();
	test("account migration stores deployment-wide accounts, invitations, tokens and audit entries", async () => {
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, created_at) VALUES ('u', 'owner@example.test', 'Owner', 'owner', 1)",
		).run();
		assert.deepEqual(await oneRow("SELECT * FROM users WHERE id = 'u'"), {
			id: "u",
			email: "owner@example.test",
			name: "Owner",
			role: "owner",
			games: "*",
			pw_hash: null,
			pw_salt: null,
			pw_iter: null,
			gen: 0,
			created_at: 1,
			disabled_at: null,
		});
		await assert.rejects(
			env.DB.prepare(
				"INSERT INTO users (id, email, name, role, created_at) VALUES ('other', 'owner@example.test', 'Other', 'viewer', 2)",
			).run(),
			/UNIQUE/,
		);
		await env.DB.prepare(
			"INSERT INTO invites (token_hash, user_id, purpose, expires_at) VALUES ('invite-hash', 'u', 'invite', 100)",
		).run();
		assert.deepEqual(await oneRow("SELECT * FROM invites"), {
			token_hash: "invite-hash",
			issued_by: null,
			user_id: "u",
			purpose: "invite",
			expires_at: 100,
			used_at: null,
		});
		await env.DB.prepare(
			"INSERT INTO api_tokens (id, hash, name, role, games, created_at) VALUES ('t', 'token-hash', 'Agent', 'editor', '[\"A\"]', 1)",
		).run();
		assert.deepEqual(await oneRow("SELECT * FROM api_tokens"), {
			id: "t",
			hash: "token-hash",
			name: "Agent",
			user_id: null,
			role: "editor",
			games: '["A"]',
			write: 0,
			created_at: 1,
			last_used_day: null,
			expires_at: null,
			revoked_at: null,
		});
		await assert.rejects(
			env.DB.prepare(
				"INSERT INTO api_tokens (id, hash, name, role, games, created_at) VALUES ('t2', 'token-hash', 'Other', 'viewer', '*', 1)",
			).run(),
			/UNIQUE/,
		);
		await env.DB.prepare("INSERT INTO audit (ts, actor, actor_kind, action) VALUES (1, 'u', 'user', 'sign_in')").run();
		assert.deepEqual(await oneRow("SELECT * FROM audit"), {
			id: 1,
			ts: 1,
			actor: "u",
			actor_kind: "user",
			game: null,
			action: "sign_in",
			target: null,
			detail: null,
		});
		for (const [index, columns] of [
			["audit_by_game", ["game", "ts"]],
			["audit_by_ts", ["ts"]],
		] as const) {
			const { results } = await env.DB.prepare(`PRAGMA index_info(${index})`).all<{ name: string }>();
			assert.deepEqual(
				results.map((r) => r.name),
				columns,
			);
		}
	});
});

test("an unknown email still runs one PBKDF2 check against the fixed dummy salt", async (t) => {
	// Only prepare/bind/first are used here; this fake deliberately has no other D1 or Env bindings.
	const bindings = { DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) } } as unknown as Env;
	const derive = t.mock.method(crypto.subtle, "deriveBits");
	assert.equal(await signIn(bindings, "missing@example.test", "wrong"), null);
	assert.equal(derive.mock.callCount(), 1);
	const algorithm = derive.mock.calls[0].arguments[0] as Pbkdf2Params;
	assert.equal(algorithm.name, "PBKDF2");
	assert.equal(algorithm.iterations, 100_000);
	assert.deepEqual(algorithm.salt, Uint8Array.from(Buffer.from(DUMMY_SALT, "hex")));
	assert.match(DUMMY_HASH, /^[0-9a-f]{64}$/);
});

const request = (authorization?: string, cookie?: string) =>
	new Request("http://x", {
		headers: {
			...(authorization ? { authorization } : {}),
			...(cookie ? { cookie: `__Host-mw_session=${cookie}` } : {}),
		},
	});
const owner: Principal = {
	kind: "admin_token",
	id: null,
	name: "Admin token",
	role: "owner",
	games: "*",
	write: true,
};

test("an unmatched mw_ Bearer can be the admin token but never falls back to a cookie", async () => {
	// This lookup only needs prepare/bind/first; no Worker listener is available in the sandbox.
	const bindings = {
		ADMIN_TOKEN: "mw_x",
		DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) },
	} as unknown as Env;
	assert.deepEqual(await authenticate(request("Bearer mw_x"), bindings), owner);
	assert.equal(
		await authenticate(request("Bearer mw_wrong", await sessionValue(bindings.ADMIN_TOKEN)), bindings),
		null,
	);
});

test("admin credentials retain their principal and invalid headers never fall back to cookies", async () => {
	// The admin token in a header needs no database, so it still works with D1 down; only its session cookie reads the
	// time of the last sign-out (none here). This lookup only needs prepare/first.
	const env = {
		ADMIN_TOKEN: "s3cret",
		DB: { prepare: () => ({ first: async () => null }) },
	} as unknown as Env;
	for (const req of [request("Bearer s3cret"), request(`Basic ${btoa("user:s3cret")}`)])
		assert.deepEqual(await authenticate(req, { ADMIN_TOKEN: "s3cret" } as Env), owner);
	const cookie = await sessionValue(env.ADMIN_TOKEN);
	for (const req of [request("Bearer s3cret"), request(`Basic ${btoa("user:s3cret")}`), request(undefined, cookie)])
		assert.deepEqual(await authenticate(req, env), owner);
	for (const req of [
		request(),
		request("Basic %%%", cookie),
		request("Bearer wrong", cookie),
		request(undefined, "forged"),
	])
		assert.equal(await authenticate(req, env), null);
	assert.equal(
		await authenticate(
			request(undefined, await sessionValue(env.ADMIN_TOKEN, String(Date.now() - 31 * 86400000))),
			env,
		),
		null,
	);
	assert.equal(await authenticate(request(undefined, cookie), { ...env, ADMIN_TOKEN: "changed" }), null);
	assert.equal(await authenticate(request("Bearer s3cret"), { ...env, ADMIN_TOKEN: "" }), null);
});

describe("authentication", () => {
	useWorker();
	test("user sessions are signed, expire, and read the user's current role and games", async () => {
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, games, created_at) VALUES ('session-user', 'session@example.test', 'Editor', 'editor', '[\"A\"]', 0)",
		).run();
		const cookie = await userSession(env, "session-user", 0);
		assert.match(cookie, /^u\.session-user\.0\.\d+\.[0-9a-f]{64}$/);
		assert.deepEqual(await authenticate(request(undefined, cookie), env), {
			kind: "user",
			id: "session-user",
			name: "Editor",
			role: "editor",
			games: ["A"],
			write: true,
		});
		for (const bad of [
			cookie.replace(".0.", ".1."),
			`${cookie}x`,
			"u.missing.0.1.bad",
			"u.short",
			await userSession(env, "session-user", 0, String(Date.now() - 30 * 86400000)),
			await userSession(env, "session-user", 0, String(Date.now() + 86400000)),
		])
			assert.equal(await authenticate(request(undefined, bad), env), null);
		assert.equal(await authenticate(request(undefined, cookie), { ...env, ADMIN_TOKEN: "changed" }), null);
		await env.DB.prepare("UPDATE users SET games = '*', role = 'viewer' WHERE id = 'session-user'").run();
		assert.equal((await authenticate(request(undefined, cookie), env))?.games, "*");
		assert.equal((await authenticate(request(undefined, cookie), env))?.role, "viewer");
		await env.DB.prepare("DELETE FROM users WHERE id = 'session-user'").run();
		assert.equal(await authenticate(request(undefined, cookie), env), null);
	});

	test("signing out ends the session on the server, not only in the browser", async (t) => {
		const logout = (cookie: string) =>
			send("/api/logout", { method: "POST", headers: { cookie: `__Host-mw_session=${cookie}` } });
		// A member's sign-out ends their sessions everywhere: a copied cookie stops working too.
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, games, created_at) VALUES ('leaving-user', 'leaving@example.test', 'Leaving', 'viewer', '*', 0)",
		).run();
		t.after(() => env.DB.prepare("DELETE FROM users WHERE id = 'leaving-user'").run());
		const member = await userSession(env, "leaving-user", 0);
		const other = await userSession(env, "leaving-user", 0, String(Date.now() - 1000));
		assert.equal((await authenticate(request(undefined, member), env))?.id, "leaving-user");
		assert.equal((await logout(member)).status, 200);
		assert.equal(await authenticate(request(undefined, member), env), null);
		assert.equal(await authenticate(request(undefined, other), env), null);

		// The admin token's sessions end at sign-out; one signed in after works, and the token itself still does.
		t.after(() => env.DB.prepare("DELETE FROM settings WHERE key = 'admin:signed-out'").run());
		const admin = await sessionValue(env.ADMIN_TOKEN, String(Date.now() - 1000));
		assert.equal((await authenticate(request(undefined, admin), env))?.kind, "admin_token");
		assert.equal((await logout(admin)).status, 200);
		assert.equal(await authenticate(request(undefined, admin), env), null);
		await new Promise((resolve) => setTimeout(resolve, 5));
		const after = await sessionValue(env.ADMIN_TOKEN);
		assert.equal((await authenticate(request(undefined, after), env))?.kind, "admin_token");
		assert.equal((await authenticate(request(`Bearer ${env.ADMIN_TOKEN}`), env))?.kind, "admin_token");

		// Signing out with no session, or a forged one, ends nothing.
		assert.equal((await logout("forged")).status, 200);
		assert.equal((await send("/api/logout", { method: "POST" })).status, 200);
	});

	test("API tokens use the whole token hash, reject expired or revoked tokens, and update usage once a day", async () => {
		const token = "mw_t1_secret";
		const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("hex");
		await env.DB.prepare(
			"INSERT INTO api_tokens (id, hash, name, role, games, write, created_at) VALUES ('t1', ?, 'Agent', 'editor', '[\"A\"]', 1, 0)",
		)
			.bind(hash)
			.run();
		const expected: Principal = {
			kind: "api_token",
			id: "t1",
			name: "Agent",
			role: "editor",
			games: ["A"],
			write: true,
		};
		assert.deepEqual(await authenticate(request(`Bearer ${token}`), env), expected);
		assert.equal(
			(await oneRow<{ last_used_day: string }>("SELECT last_used_day FROM api_tokens WHERE id = 't1'")).last_used_day,
			new Date().toISOString().slice(0, 10),
		);
		// A trigger makes any redundant UPDATE fail, including an UPDATE that writes the same date.
		await env.DB.prepare(
			"CREATE TRIGGER no_redundant_usage BEFORE UPDATE ON api_tokens WHEN NEW.last_used_day = OLD.last_used_day BEGIN SELECT RAISE(FAIL, 'redundant update'); END",
		).run();
		assert.deepEqual(await authenticate(request(`Bearer ${token}`), env), expected);
		await env.DB.prepare("DROP TRIGGER no_redundant_usage").run();
		await env.DB.prepare(
			"UPDATE api_tokens SET last_used_day = '2000-01-01', games = '*', write = 0 WHERE id = 't1'",
		).run();
		assert.deepEqual(await authenticate(request(`Bearer ${token}`), env), { ...expected, games: "*", write: false });
		for (const bad of ["mw_t1_wrong", "mw_other_secret", "mw_", "mw_t1_"])
			assert.equal(await authenticate(request(`Bearer ${bad}`, await sessionValue(env.ADMIN_TOKEN)), env), null);
		await env.DB.prepare("UPDATE api_tokens SET expires_at = ? WHERE id = 't1'")
			.bind(Date.now() - 1)
			.run();
		assert.equal(await authenticate(request(`Bearer ${token}`), env), null);
		await env.DB.prepare("UPDATE api_tokens SET expires_at = NULL, revoked_at = 0 WHERE id = 't1'").run();
		assert.equal(await authenticate(request(`Bearer ${token}`), env), null);
		assert.equal(await authenticate(request(`Bearer ${token}`), { ...env, ADMIN_TOKEN: token }), null);
	});
});

test("stored game scope parsing accepts only a wildcard or a string array", () => {
	assert.equal(parseGames("*"), "*");
	assert.deepEqual(parseGames("[]"), []);
	assert.deepEqual(parseGames('["A", "B"]'), ["A", "B"]);
	for (const value of ["broken", "null", "{}", '"A"', "[1]", '["A", null]']) assert.equal(parseGames(value), null);
});

test("malformed stored game scopes fail authentication for users and API tokens", async () => {
	for (const games of ["broken", "null", "{}", '"A"', "[1]", '["A", null]']) {
		// These authentication paths only read one row and optionally update token usage.
		const bindings = {
			ADMIN_TOKEN: "test-secret",
			DB: {
				prepare: () => ({
					bind: () => ({
						first: async () => ({
							id: "scope",
							name: "Scope",
							role: "viewer",
							games,
							gen: 0,
							disabled_at: null,
							user_id: null,
							revoked_at: null,
							expires_at: null,
							last_used_day: new Date().toISOString().slice(0, 10),
							write: 0,
						}),
					}),
				}),
			},
		} as unknown as Env;
		assert.equal(await authenticate(request(undefined, await userSession(bindings, "scope", 0)), bindings), null);
		assert.equal(await authenticate(request("Bearer mw_scope_secret"), bindings), null);
	}
});

describe("tokens follow their creator's current access", () => {
	useWorker();
	test("narrowing a member limits older tokens and demotion refuses tune routes", async () => {
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, games, created_at) VALUES ('creator', 'creator@example.test', 'Creator', 'admin', '*', 0)",
		).run();
		const token = "mw_narrow_secret";
		const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("hex");
		await env.DB.prepare(
			"INSERT INTO api_tokens (id, hash, name, user_id, role, games, write, created_at) VALUES ('narrow', ?, 'Agent', 'creator', 'admin', '*', 1, 0)",
		)
			.bind(hash)
			.run();
		assert.equal((await authenticate(request(`Bearer ${token}`), env))?.role, "admin");
		// The token carries its maker, whose AI messages it spends.
		assert.equal((await authenticate(request(`Bearer ${token}`), env))?.owner_id, "creator");
		await env.DB.prepare("UPDATE users SET role = 'viewer', games = '[\"A\"]' WHERE id = 'creator'").run();
		const principal = await authenticate(request(`Bearer ${token}`), env);
		assert.equal(principal?.role, "viewer");
		assert.deepEqual(principal?.games, ["A"]);
		assert.equal((await api("/games/A/config", { method: "PUT", token, body: {} })).status, 403);
		assert.equal((await api("/games/B/config", { token })).status, 404);
		await env.DB.prepare("UPDATE api_tokens SET role = 'editor', games = '[\"A\",\"B\"]' WHERE id = 'narrow'").run();
		await env.DB.prepare("UPDATE users SET role = 'admin', games = '[\"B\"]' WHERE id = 'creator'").run();
		assert.equal((await authenticate(request(`Bearer ${token}`), env))?.role, "editor");
		assert.deepEqual((await authenticate(request(`Bearer ${token}`), env))?.games, ["B"]);
		await env.DB.prepare("UPDATE users SET games = '*' WHERE id = 'creator'").run();
		assert.deepEqual((await authenticate(request(`Bearer ${token}`), env))?.games, ["A", "B"]);
		await env.DB.prepare("UPDATE users SET games = '{}' WHERE id = 'creator'").run();
		assert.equal(await authenticate(request(`Bearer ${token}`), env), null);
	});
});

describe("share links", () => {
	useWorker();
	test("a share token reads as a viewer of one game, with what each chart asks, and only while it lives", async () => {
		const token = `mws_${"ab".repeat(32)}`;
		const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("hex");
		await env.DB.prepare(
			"INSERT INTO segments (project_id, id, name, def, updated_at) VALUES ('A', 'kept', 'Kept', '{}', 0)",
		).run();
		const layout = [
			{ metric: "dau", grain: "hour" },
			{ metric: "new_installs", segments: ["kept", "gone"] },
			{ metric: "custom_funnel", funnel: "gone" },
			{ metric: "revenue", dim: "platform", field: "ignored", segment: "gone" },
		];
		await env.DB.prepare(
			"INSERT INTO dashboards (project_id, id, name, layout, position, updated_at) VALUES ('A', 'shown', 'Shown', ?, 0, 0)",
		)
			.bind(JSON.stringify(layout))
			.run();
		await env.DB.prepare(
			"INSERT INTO shares (project_id, id, token_hash, dashboard, created_by, created_at) VALUES ('A', 's1', ?, 'shown', 'admin_token', 0)",
		)
			.bind(hash)
			.run();
		const none = {
			dim: null,
			field: null,
			segment: null,
			funnel: null,
			start: null,
			back: null,
			grain: null,
			event: null,
		};
		assert.deepEqual(await authenticateShare(env, token), {
			kind: "share",
			id: "s1",
			name: "Share link",
			role: "viewer",
			games: ["A"],
			write: false,
			metrics: ["dau", "new_installs", "revenue"],
			dashboard: "shown",
			asks: [
				{ ...none, metric: "dau", grain: "hour" },
				{ ...none, metric: "dau" },
				{ ...none, metric: "new_installs", segment: "kept" },
				{ ...none, metric: "revenue", dim: "platform" },
			],
		});
		// The header is the admin API's alone: authenticate never reads it.
		assert.equal(await authenticate(new Request("http://x", { headers: { [SHARE_HEADER]: token } }), env), null);
		assert.equal(await authenticate(request(`Bearer ${token}`), env), null);
		assert.equal(await authenticateShare(env, token.slice(0, -1)), null, "not a token's shape");
		await env.DB.prepare("UPDATE shares SET expires_at = 1 WHERE id = 's1'").run();
		assert.equal(await authenticateShare(env, token), null);
		await env.DB.prepare("UPDATE shares SET expires_at = NULL, revoked_at = 1 WHERE id = 's1'").run();
		assert.equal(await authenticateShare(env, token), null);
		await env.DB.prepare("UPDATE shares SET revoked_at = NULL WHERE id = 's1'").run();
		assert.ok(await authenticateShare(env, token));
		// The maker is read from created_by: a member by "user:" and id, or the admin token. Nothing else is a maker.
		assert.equal(await authenticateShare({ ...env, ADMIN_TOKEN: "" }, token), null, "the admin token is gone");
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, games, created_at) VALUES ('admin_token', 'm@example.test', 'M', 'owner', '*', 0)",
		).run();
		for (const by of ["admin_token", "user:admin_token", "u", "user:", "user:nobody"]) {
			await env.DB.prepare("UPDATE shares SET created_by = ? WHERE id = 's1'").bind(by).run();
			const works = by === "admin_token" || by === "user:admin_token";
			assert.equal(!!(await authenticateShare(env, token)), works, by);
		}
		// A member whose id reads like the marker is still that member: their link needs no admin token.
		await env.DB.prepare("UPDATE shares SET created_by = 'user:admin_token' WHERE id = 's1'").run();
		assert.ok(await authenticateShare({ ...env, ADMIN_TOKEN: "" }, token));
		await env.DB.prepare("DELETE FROM dashboards WHERE id = 'shown'").run();
		assert.equal(await authenticateShare(env, token), null);
	});
});

describe("the session cookie", () => {
	useWorker();
	const set = (url: string) => sessionResponse(new URL(url), "u.v").headers.get("set-cookie");
	test("is Secure and host-locked on every real host, whatever scheme reached the Worker", () => {
		// celld's TLS proxy hands the Worker http: the browser still sees HTTPS.
		for (const url of ["https://app.example.test/api/login", "http://app.example.test/api/login"])
			assert.equal(set(url), "__Host-mw_session=u.v; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000", url);
	});
	test("is plain on a local dev host, where a browser may refuse a Secure cookie over http", () => {
		for (const host of ["localhost:8787", "127.0.0.1:9876", "[::1]:8787", "maywind.localhost"])
			assert.equal(
				set(`http://${host}/api/login`),
				"mw_session=u.v; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000",
				host,
			);
	});
	test("is read only under its own host's name, so a cookie planted without the prefix is ignored", async () => {
		const value = await sessionValue("s3cret");
		const at = (url: string, cookie: string) => authenticate(new Request(url, { headers: { cookie } }), env);
		assert.equal((await at("https://app.example.test/", `__Host-mw_session=${value}`))?.role, "owner");
		assert.equal(await at("https://app.example.test/", `mw_session=${value}`), null);
		assert.equal((await at("http://localhost:8787/", `mw_session=${value}`))?.role, "owner");
	});
	test("is cleared under the same name and flags on sign-out", async () => {
		const out = await handle(new Request("https://app.example.test/api/logout", { method: "POST" }), env);
		assert.equal(
			out.headers.get("set-cookie"),
			"__Host-mw_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
		);
	});
});

describe("a known browser", () => {
	useWorker();
	const knownPassword = "known browser password";
	const knownEmail = "known@example.test";
	let address = 0;
	// Each try comes from an address of its own, so only the limit per email counts. The Worker's own counter starts with
	// the first try; the local binding's minute ends with the clock's, which could fall between two tries.
	const tryIn = (pw: string, cookie = "", as = knownEmail) =>
		handle(
			new Request("http://x/api/login", {
				method: "POST",
				body: JSON.stringify({ email: as, password: pw }),
				headers: { "cf-connecting-ip": `203.0.113.${++address}`, ...(cookie ? { cookie } : {}) },
			}),
			{ ...env, LOGIN_ACCOUNT_LIMITER: undefined } as unknown as Env, // celld has no such binding
		);

	test("a browser a member signed in from before still signs in while strangers use up the tries at that email", async () => {
		const { hash, salt } = await hashPassword(knownPassword);
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, games, pw_hash, pw_salt, created_at) VALUES ('known', ?, 'K', 'viewer', '*', ?, ?, 0)",
		)
			.bind(knownEmail, hash, salt)
			.run();
		const first = await tryIn(knownPassword);
		assert.equal(first.status, 200);
		const set = first.headers.getSetCookie();
		assert.equal(set.length, 2);
		assert.match(set[1], /^__Host-mw_known=[0-9a-f]{32}\.[0-9a-f]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict;/);
		assert.doesNotMatch(set[1], /example/);
		const known = set[1].split(";")[0];
		for (let i = 0; i < 29; i++) assert.equal((await tryIn("wrong")).status, 401);
		assert.equal((await tryIn(knownPassword)).status, 429, "a new browser is held up");
		assert.equal((await tryIn(knownPassword, known)).status, 200, "the known one isn't");
		assert.equal(
			(await tryIn(knownPassword, `${known.slice(0, -1)}z`)).status,
			429,
			"a forged cookie counts for nothing",
		);
	});

	test("a known browser has a limit of its own, and counts only for the email that signed in there", async () => {
		const known = (await tryIn(knownPassword, "", knownEmail)).headers.getSetCookie();
		assert.equal(known.length, 0, "still held up, so no cookie for a refused sign-in");
		const { hash, salt } = await hashPassword(knownPassword);
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, games, pw_hash, pw_salt, created_at) VALUES ('known2', 'known2@example.test', 'K', 'viewer', '*', ?, ?, 0)",
		)
			.bind(hash, salt)
			.run();
		const cookie = (await tryIn(knownPassword, "", "known2@example.test")).headers.getSetCookie()[1].split(";")[0];
		assert.equal((await tryIn(knownPassword, cookie)).status, 429, "another member's cookie");
		for (let i = 0; i < 30; i++) assert.equal((await tryIn("wrong", cookie, "known2@example.test")).status, 401);
		assert.equal((await tryIn(knownPassword, cookie, "known2@example.test")).status, 429);
	});

	test("a cookie made for an email that ends in another member's email doesn't count for that member", async () => {
		const url = new URL("https://app.example.test/api/login");
		const made = await knownBrowserCookie(env, url, `x:${knownEmail}`);
		const [name, id, signed] = made.split(";")[0].split(/[=.]/);
		const known = (value: string, email: string) =>
			knownBrowser(new Request(url, { headers: { cookie: `${name}=${value}` } }), env, email);
		assert.equal(await known(`${id}.${signed}`, `x:${knownEmail}`), id);
		// The same signed text, with the "x" moved from the email to the id.
		assert.equal(await known(`${id}:x.${signed}`, knownEmail), null);
	});
});
