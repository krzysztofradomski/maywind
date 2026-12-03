// Organisation API: invitations, account changes and scoped API tokens.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Role, userSession } from "../../src/auth.ts";
import { api, env, oneRow, useWorker } from "../worker.ts";

useWorker();
type Invitation = { id: string; link: string };
type Minted = { id: string; token: string };
const password = "twelve characters or more";
const invitePath = (link: string) => `/invites/${link.split("/invite/")[1]}`;
async function member(role: Role, games: "*" | string[] = "*") {
	const email = `${crypto.randomUUID()}@example.test`;
	const created = await api<Invitation>("/users", { method: "POST", body: { email, name: role, role, games } });
	assert.equal(created.status, 201);
	const accepted = await api(invitePath(created.body.link), { method: "POST", token: null, body: { password } });
	assert.equal(accepted.status, 200);
	return { id: created.body.id, token: null, headers: { cookie: accepted.headers.get("set-cookie")!.split(";")[0] } };
}

test("an invite link sets a password once", async () => {
	const created = await api<Invitation>("/users", {
		method: "POST",
		body: { email: "  INVITED@example.test ", name: "Invited", role: "viewer", games: ["A"] },
	});
	assert.equal(created.status, 201);
	assert.match(created.body.id, /^u_[0-9a-f]{16}$/);
	assert.match(created.body.link, /^http:\/\/x\/#\/invite\/[0-9a-f]{48}$/);
	const path = invitePath(created.body.link);
	const short = await api(path, { method: "POST", token: null, body: { password: "short" } });
	assert.equal(short.status, 400);
	assert.deepEqual(short.body, { error: "Use at least 12 characters." });
	const accepted = await api(path, { method: "POST", token: null, body: { password, name: "Ready" } });
	assert.equal(accepted.status, 200);
	assert.match(accepted.headers.get("set-cookie")!, /HttpOnly;.*SameSite=Strict/);
	assert.equal(
		(await api("/me", { token: null, headers: { cookie: accepted.headers.get("set-cookie")!.split(";")[0] } })).status,
		200,
	);
	const again = await api(path, { method: "POST", token: null, body: { password } });
	assert.equal(again.status, 410);
	assert.deepEqual(again.body, { error: "This link has expired. Ask for a new one." });
	const login = await api("/login", {
		method: "POST",
		token: null,
		body: { email: " INVITED@example.test ", password },
	});
	assert.equal(login.status, 200);
	assert.equal(
		(await oneRow<{ email: string }>("SELECT email FROM users WHERE id = ?", created.body.id)).email,
		"invited@example.test",
	);
	assert.equal(
		(
			await api("/users", {
				method: "POST",
				body: { email: "INVITED@example.test", name: "Duplicate", role: "viewer", games: "*" },
			})
		).status,
		409,
	);
});

test("an editor can't mint an admin token", async () => {
	const editor = await member("editor");
	const response = await api("/tokens", {
		...editor,
		method: "POST",
		body: { name: "Agent", role: "admin", games: "*", write: true },
	});
	assert.equal(response.status, 403);
	assert.deepEqual(response.body, { error: "A token can't have more than your own role." });
});

test("a viewer's token for games it can't see is refused", async () => {
	const viewer = await member("viewer", ["A"]);
	for (const games of [["B"], "*"]) {
		assert.equal(
			(
				await api("/tokens", {
					...viewer,
					method: "POST",
					body: { name: "Agent", role: "viewer", games, write: false },
				})
			).status,
			403,
		);
	}
});

test("an admin can't demote an owner", async () => {
	const owner = await member("owner");
	const admin = await member("admin");
	assert.equal((await api(`/users/${owner.id}`, { ...admin, method: "PATCH", body: { role: "viewer" } })).status, 403);
});

test("a revoked token stops at once", async () => {
	const editor = await member("editor", ["A"]);
	const minted = await api<Minted>("/tokens", {
		...editor,
		method: "POST",
		body: { name: "Agent", role: "editor", games: ["A"], write: true },
	});
	assert.equal(minted.status, 201);
	assert.match(minted.body.token, /^mw_[0-9a-f]{16}_[0-9a-f]{48}$/);
	assert.equal((await api("/me", { token: minted.body.token })).status, 200);
	const listed = await api<{ tokens: { id: string; user_id: string; hash?: string }[] }>("/tokens", editor);
	assert.equal(listed.status, 200);
	assert.ok(listed.body.tokens.some((t) => t.id === minted.body.id));
	assert.ok(listed.body.tokens.every((t) => t.user_id === editor.id && !("hash" in t)));
	const other = await member("viewer");
	assert.equal((await api(`/tokens/${minted.body.id}`, { ...other, method: "DELETE" })).status, 403);
	assert.equal((await api(`/tokens/${minted.body.id}`, { ...editor, method: "DELETE" })).status, 200);
	assert.equal((await api("/me", { token: minted.body.token })).status, 401);
	assert.ok(
		(await oneRow<{ revoked_at: number }>("SELECT revoked_at FROM api_tokens WHERE id = ?", minted.body.id)).revoked_at,
	);
});

test("a reset link ends the user's other sessions", async () => {
	const user = await member("editor");
	const before = await oneRow<{ gen: number }>("SELECT gen FROM users WHERE id = ?", user.id);
	const otherCookie = `mw_session=${await userSession(env, user.id, before.gen)}`;
	const reset = await api<{ link: string }>(`/users/${user.id}/reset`, { method: "POST" });
	assert.equal(reset.status, 200);
	const accepted = await api(invitePath(reset.body.link), {
		method: "POST",
		token: null,
		body: { password: "replacement password" },
	});
	assert.equal(accepted.status, 200);
	assert.equal((await api("/me", { token: null, headers: { cookie: otherCookie } })).status, 401);
	assert.equal(
		(await api("/me", { token: null, headers: { cookie: accepted.headers.get("set-cookie")!.split(";")[0] } })).status,
		200,
	);
});

test("team writes validate roles, games and account changes invalidate sessions", async () => {
	for (const invalid of [
		{ role: "other" },
		{ games: {} },
		{ games: [1] },
		{ games: ["missing"] },
		{ games: Array<string>(201).fill("A") },
	]) {
		assert.equal(
			(
				await api("/users", {
					method: "POST",
					body: {
						email: `${crypto.randomUUID()}@example.test`,
						name: "Invalid",
						role: "viewer",
						games: "*",
						...invalid,
					},
				})
			).status,
			400,
		);
	}
	const editor = await member("editor");
	const patch = (body: Record<string, unknown>) => api(`/users/${editor.id}`, { method: "PATCH", body });
	assert.equal((await patch({ role: "unknown" })).status, 400);
	assert.equal((await patch({ games: ["missing"] })).status, 400);
	assert.equal((await patch({ disabled: "false" })).status, 400);
	assert.equal((await patch({ games: ["A"] })).status, 200);
	assert.equal((await api("/me", editor)).status, 401);
	assert.equal((await patch({ disabled: true })).status, 200);
	assert.notEqual(
		(await oneRow<{ disabled_at: number | null }>("SELECT disabled_at FROM users WHERE id = ?", editor.id)).disabled_at,
		null,
	);
	assert.equal((await patch({ disabled: false })).status, 200);
	assert.equal(
		(await oneRow<{ disabled_at: number | null }>("SELECT disabled_at FROM users WHERE id = ?", editor.id)).disabled_at,
		null,
	);
});

test("expired links cannot set a password and link lifetimes use milliseconds", async () => {
	const created = await api<Invitation>("/users", {
		method: "POST",
		body: { email: "expiry@example.test", name: "Expiry", role: "viewer", games: "*" },
	});
	const invite = await oneRow<{ token_hash: string; expires_at: number; purpose: string }>(
		"SELECT token_hash, expires_at, purpose FROM invites WHERE user_id = ?",
		created.body.id,
	);
	assert.equal(invite.purpose, "invite");
	assert.ok(Math.abs(invite.expires_at - Date.now() - 7 * 86400000) < 10000);
	assert.match(invite.token_hash, /^[0-9a-f]{64}$/);
	assert.notEqual(invite.token_hash, created.body.link.split("/invite/")[1]);
	await env.DB.prepare("UPDATE invites SET expires_at = 0 WHERE user_id = ?").bind(created.body.id).run();
	assert.equal(
		(await api(invitePath(created.body.link), { method: "POST", token: null, body: { password } })).status,
		410,
	);
	const reset = await api<{ link: string }>(`/users/${created.body.id}/reset`, { method: "POST" });
	assert.match(reset.body.link, /^http:\/\/x\/#\/invite\/[0-9a-f]{48}$/);
	const row = await oneRow<{ expires_at: number }>(
		"SELECT expires_at FROM invites WHERE user_id = ? AND purpose = 'reset'",
		created.body.id,
	);
	assert.ok(Math.abs(row.expires_at - Date.now() - 86400000) < 10000);
});

test("read-only creators cannot mint writable tokens and admin-created tokens have no member", async () => {
	const mint = (body: Record<string, unknown>, token?: string) =>
		api<Minted>("/tokens", { method: "POST", token, body });
	const created = await mint({ name: "Read only", role: "admin", games: "*", write: false });
	assert.equal(created.status, 201);
	assert.equal(
		(await oneRow<{ user_id: string | null }>("SELECT user_id FROM api_tokens WHERE id = ?", created.body.id)).user_id,
		null,
	);
	assert.equal(
		(await mint({ name: "Escalation", role: "admin", games: "*", write: true }, created.body.token)).status,
		403,
	);
	const allowed = await mint(
		{ name: "Read only child", role: "viewer", games: ["A"], write: false, expires_days: 1 },
		created.body.token,
	);
	assert.equal(allowed.status, 201);
	const row = await oneRow<{ hash: string; expires_at: number }>(
		"SELECT hash, expires_at FROM api_tokens WHERE id = ?",
		allowed.body.id,
	);
	assert.equal(
		row.hash,
		Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(allowed.body.token))).toString("hex"),
	);
	assert.ok(Math.abs(row.expires_at - Date.now() - 86400000) < 10000);
	const listed = await api<{ tokens: Record<string, unknown>[] }>("/tokens");
	assert.ok(listed.body.tokens.every((t) => !("hash" in t)));
});
