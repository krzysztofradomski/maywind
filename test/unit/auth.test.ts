import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import { describe, test } from "node:test";
import { type Action, can, checkPassword, hashPassword, type Principal, type Role, seesGame } from "../../src/auth.ts";
import { can as pureCan, seesGame as pureSeesGame } from "../../src/roles.ts";
import { env, oneRow, useWorker } from "../worker.ts";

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
	assert.deepEqual(await hashPassword(password, salt), { hash: expected, salt });
	const first = await hashPassword(password);
	const second = await hashPassword(password);
	assert.match(first.salt, /^[0-9a-f]{32}$/);
	assert.match(first.hash, /^[0-9a-f]{64}$/);
	assert.notEqual(first.salt, second.salt);
	assert.notEqual(first.hash, second.hash);
	assert.equal(await checkPassword(password, first.hash, second.salt), false);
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
