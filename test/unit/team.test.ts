// Organisation API: invitations, account changes and scoped API tokens.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { hashPassword, type Role, userSession } from "../../src/auth.ts";
import { HttpError } from "../../src/http.ts";
import { putSetting } from "../../src/jobs.ts";
import { managesTeamWhileSignedIn } from "../../src/routes.ts";
import { createToken, updateUser } from "../../src/team.ts";
import { api, env, handle, oneRow, useWorker } from "../worker.ts";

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
	assert.equal((await oneRow<{ role: Role }>("SELECT role FROM users WHERE id = ?", owner.id)).role, "owner");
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
	const otherCookie = `__Host-mw_session=${await userSession(env, user.id, before.gen)}`;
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

test("API tokens cannot mint children and admin-created tokens have no member", async () => {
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
	assert.equal(allowed.status, 403);
	assert.deepEqual(allowed.body, { error: "Create tokens while signed in." });
	const expiring = await mint({ name: "Expiring", role: "viewer", games: ["A"], write: false, expires_days: 1 });
	assert.equal(expiring.status, 201);
	const row = await oneRow<{ hash: string; expires_at: number }>(
		"SELECT hash, expires_at FROM api_tokens WHERE id = ?",
		expiring.body.id,
	);
	assert.equal(
		row.hash,
		Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(expiring.body.token))).toString("hex"),
	);
	assert.ok(Math.abs(row.expires_at - Date.now() - 86400000) < 10000);
	const listed = await api<{ tokens: Record<string, unknown>[] }>("/tokens");
	assert.ok(listed.body.tokens.every((t) => !("hash" in t)));
});

test("a scoped admin cannot widen itself, grant all games, or reset an unscoped admin", async () => {
	const admin = await member("admin", ["A"]);
	const unscoped = await member("admin");
	for (const body of [{ games: "*" }, { role: "viewer" }]) {
		const response = await api(`/users/${admin.id}`, { ...admin, method: "PATCH", body });
		assert.equal(response.status, 403);
		assert.deepEqual(response.body, { error: "You can't change your own access." });
	}
	const created = await api("/users", {
		...admin,
		method: "POST",
		body: { email: `${crypto.randomUUID()}@example.test`, name: "Admin", role: "admin", games: "*" },
	});
	assert.equal(created.status, 403);
	assert.deepEqual(created.body, { error: "You can't give more access than you have." });
	for (const [path, method, body] of [
		[`/users/${unscoped.id}/reset`, "POST", {}],
		[`/users/${unscoped.id}`, "PATCH", { games: ["A"] }],
		[`/users/${unscoped.id}`, "PATCH", { disabled: true }],
	] as const) {
		const response = await api(path, { ...admin, method, body });
		assert.equal(response.status, 403);
		assert.deepEqual(response.body, { error: "You can't change a member with more access than you have." });
	}
	const viewer = await api<Invitation>("/users", {
		...admin,
		method: "POST",
		body: { email: `${crypto.randomUUID()}@example.test`, name: "Viewer", role: "viewer", games: ["A"] },
	});
	assert.equal(viewer.status, 201);
	assert.equal(
		(await api(`/users/${viewer.body.id}`, { ...admin, method: "PATCH", body: { games: "*" } })).status,
		403,
	);
	assert.equal((await api(`/users/${admin.id}`, { ...admin, method: "PATCH", body: { disabled: true } })).status, 200);
});

test("role-only changes must keep the final grant within the caller's access", async () => {
	for (const scope of [["A"], "*"] as const) {
		const admin = await member("admin", scope === "*" ? "*" : [...scope]);
		for (const rank of ["viewer", "editor"] as const) {
			const target = await member(rank, ["A"]);
			const before = await oneRow("SELECT role, games, gen, disabled_at FROM users WHERE id = ?", target.id);
			for (const body of [{ role: "owner" }, { role: "owner", disabled: true }]) {
				const response = await api(`/users/${target.id}`, { ...admin, method: "PATCH", body });
				assert.equal(response.status, 403);
				assert.deepEqual(response.body, { error: "You can't give more access than you have." });
				assert.deepEqual(
					await oneRow("SELECT role, games, gen, disabled_at FROM users WHERE id = ?", target.id),
					before,
				);
			}
		}
	}
});

test("a scoped admin can promote a contained viewer to admin without sending games", async () => {
	const admin = await member("admin", ["A"]);
	const viewer = await member("viewer", ["A"]);
	assert.equal((await api(`/users/${viewer.id}`, { ...admin, method: "PATCH", body: { role: "admin" } })).status, 200);
	assert.deepEqual(await oneRow("SELECT role, games FROM users WHERE id = ?", viewer.id), {
		role: "admin",
		games: '["A"]',
	});
});

test("owners and the admin token can promote another member to owner", async () => {
	const owner = await member("owner");
	for (const caller of [owner, {}]) {
		const viewer = await member("viewer", ["A"]);
		assert.equal(
			(await api(`/users/${viewer.id}`, { ...caller, method: "PATCH", body: { role: "owner" } })).status,
			200,
		);
		assert.equal((await oneRow<{ role: Role }>("SELECT role FROM users WHERE id = ?", viewer.id)).role, "owner");
	}
});

test("malformed stored member scopes are refused without writing or throwing", async () => {
	const admin = await member("admin", ["A"]);
	const target = await member("viewer", ["A"]);
	for (const games of ["{}", "broken", "null", "[1]"]) {
		await env.DB.prepare("UPDATE users SET games = ? WHERE id = ?").bind(games, target.id).run();
		const before = await oneRow("SELECT role, games, gen, disabled_at FROM users WHERE id = ?", target.id);
		for (const [path, method, body] of [
			[`/users/${target.id}`, "PATCH", { role: "admin" }],
			[`/users/${target.id}`, "PATCH", { games: ["A"] }],
			[`/users/${target.id}`, "PATCH", { disabled: true }],
			[`/users/${target.id}/reset`, "POST", {}],
		] as const) {
			const response = await api(path, { ...admin, method, body });
			assert.equal(response.status, 403);
			assert.deepEqual(response.body, { error: "You can't change a member with more access than you have." });
			assert.deepEqual(await oneRow("SELECT role, games, gen, disabled_at FROM users WHERE id = ?", target.id), before);
		}
	}
});

test("a read-only API token can't revoke tokens, even its owner's", async () => {
	const editor = await member("editor", ["A"]);
	const mint = (write: boolean) =>
		api<Minted>("/tokens", { ...editor, method: "POST", body: { name: "Agent", role: "editor", games: ["A"], write } });
	const reader = await mint(false);
	const sibling = await mint(true);
	const refused = await api(`/tokens/${sibling.body.id}`, { token: reader.body.token, method: "DELETE" });
	assert.equal(refused.status, 403);
	assert.equal((await api("/me", { token: sibling.body.token })).status, 200);
	assert.equal((await api(`/tokens/${sibling.body.id}`, { token: sibling.body.token, method: "DELETE" })).status, 200);
});

test("a member's own API token cannot change its owner's role or games", async () => {
	const admin = await member("admin", ["A"]);
	const minted = await api<Minted>("/tokens", {
		...admin,
		method: "POST",
		body: { name: "Own token", role: "admin", games: ["A"], write: true },
	});
	assert.equal(minted.status, 201);
	const before = await oneRow("SELECT role, games, gen FROM users WHERE id = ?", admin.id);
	for (const body of [{ role: "viewer" }, { games: "*" }, { games: ["A"] }]) {
		const response = await api(`/users/${admin.id}`, { token: minted.body.token, method: "PATCH", body });
		assert.equal(response.status, 403);
		assert.deepEqual(response.body, { error: "Manage members while signed in." });
		assert.deepEqual(await oneRow("SELECT role, games, gen FROM users WHERE id = ?", admin.id), before);
	}
});

test("scoped lists include only contained members and tokens", async () => {
	const admin = await member("admin", ["A"]);
	const visible = await member("viewer", ["A"]);
	const hidden = await member("admin");
	const otherGame = await member("viewer", ["B"]);
	const owner = await member("owner");
	const malformed = await member("viewer", ["A"]);
	await env.DB.prepare("UPDATE users SET games = '{}' WHERE id = ?").bind(malformed.id).run();
	const listed = await api<{ users: { id: string }[] }>("/users", admin);
	assert.equal(listed.status, 200);
	for (const id of [admin.id, visible.id]) assert.ok(listed.body.users.some((u) => u.id === id));
	for (const id of [hidden.id, otherGame.id, owner.id, malformed.id])
		assert.ok(!listed.body.users.some((u) => u.id === id));
	const ids: string[] = [];
	for (const [role, games] of [
		["viewer", ["A"]],
		["admin", "*"],
		["viewer", ["B"]],
		["owner", "*"],
	] as const) {
		const minted = await api<Minted>("/tokens", {
			method: "POST",
			body: { name: "Listed", role, games, write: false },
		});
		assert.equal(minted.status, 201);
		ids.push(minted.body.id);
	}
	const bad = await api<Minted>("/tokens", {
		method: "POST",
		body: { name: "Malformed", role: "viewer", games: ["A"], write: false },
	});
	await env.DB.prepare("UPDATE api_tokens SET games = '{}' WHERE id = ?").bind(bad.body.id).run();
	const tokens = await api<{ tokens: { id: string }[] }>("/tokens", admin);
	assert.equal(tokens.status, 200);
	assert.ok(tokens.body.tokens.some((t) => t.id === ids[0]));
	for (const id of [...ids.slice(1), bad.body.id]) assert.ok(!tokens.body.tokens.some((t) => t.id === id));
	for (const caller of [owner, hidden, {}]) {
		const users = await api<{ users: { id: string }[] }>("/users", caller);
		assert.ok(users.body.users.some((u) => u.id === otherGame.id));
		const allTokens = await api<{ tokens: { id: string }[] }>("/tokens", caller);
		assert.ok(ids.every((id) => allTokens.body.tokens.some((t) => t.id === id)));
	}
});

test("an admin cannot create, reset or disable an owner", async () => {
	const admin = await member("admin");
	const owner = await member("owner");
	assert.equal(
		(
			await api("/users", {
				...admin,
				method: "POST",
				body: {
					email: `${crypto.randomUUID()}@example.test`,
					name: "Owner",
					role: "owner",
					games: "*",
				},
			})
		).status,
		403,
	);
	assert.equal((await api(`/users/${owner.id}/reset`, { ...admin, method: "POST" })).status, 403);
	assert.equal((await api(`/users/${owner.id}`, { ...admin, method: "PATCH", body: { disabled: true } })).status, 403);
	assert.equal(
		(await oneRow<{ disabled_at: number | null }>("SELECT disabled_at FROM users WHERE id = ?", owner.id)).disabled_at,
		null,
	);
});

test("scope is checked before game existence for member and token grants", async () => {
	const id = crypto.randomUUID();
	const email = `${id}@example.test`;
	const { hash, salt } = await hashPassword(password);
	await env.DB.prepare(
		"INSERT INTO users (id, email, name, role, games, pw_hash, pw_salt, created_at) VALUES (?, ?, 'Admin', 'admin', ?, ?, ?, 0)",
	)
		.bind(id, email, JSON.stringify(["A", "visible-missing"]), hash, salt)
		.run();
	const login = await api("/login", { method: "POST", token: null, body: { email, password } });
	assert.equal(login.status, 200);
	const admin = { id, token: null, headers: { cookie: login.headers.get("set-cookie")!.split(";")[0] } };
	const viewer = await member("viewer", ["A"]);
	for (const games of [["B"], ["missing"], ["visible-missing", "B"]]) {
		for (const [path, method, body] of [
			["/users", "POST", { email: `${crypto.randomUUID()}@example.test`, name: "Viewer", role: "viewer", games }],
			[`/users/${viewer.id}`, "PATCH", { games }],
			["/tokens", "POST", { name: "Agent", role: "viewer", games, write: false }],
		] as const) {
			const response = await api(path, { ...admin, method, body });
			assert.equal(response.status, 403);
			assert.deepEqual(response.body, { error: "You can't give more access than you have." });
		}
	}
	for (const path of ["/users", "/tokens", `/users/${viewer.id}`]) {
		const response = await api(path, {
			...admin,
			method: path.startsWith("/users/") ? "PATCH" : "POST",
			body: {
				email: `${crypto.randomUUID()}@example.test`,
				name: "Visible",
				role: "viewer",
				games: ["visible-missing"],
				write: false,
			},
		});
		assert.equal(response.status, 400);
		assert.deepEqual(response.body, { error: "Choose existing game ids." });
	}
});

test("revoking another member's token requires containing its owner's current access", async () => {
	const admin = await member("admin", ["A"]);
	const user = await member("admin");
	const minted = await api<Minted>("/tokens", {
		...user,
		method: "POST",
		body: { name: "Agent", role: "viewer", games: ["A"], write: false },
	});
	assert.equal(minted.status, 201);
	assert.equal((await api(`/tokens/${minted.body.id}`, { ...admin, method: "DELETE" })).status, 403);
	assert.equal(
		(await oneRow<{ revoked_at: number | null }>("SELECT revoked_at FROM api_tokens WHERE id = ?", minted.body.id))
			.revoked_at,
		null,
	);
	assert.equal((await api(`/users/${user.id}`, { method: "PATCH", body: { games: ["A"] } })).status, 200);
	assert.equal((await api(`/tokens/${minted.body.id}`, { ...admin, method: "DELETE" })).status, 200);
	const unowned = await api<Minted>("/tokens", {
		method: "POST",
		body: { name: "Deployment", role: "viewer", games: ["A"], write: false },
	});
	assert.equal((await api(`/tokens/${unowned.body.id}`, { ...admin, method: "DELETE" })).status, 403);
});

test("new reset links supersede older resets and acceptance consumes all unused links", async () => {
	const created = await api<Invitation>("/users", {
		method: "POST",
		body: { email: `${crypto.randomUUID()}@example.test`, name: "Pending", role: "viewer", games: "*" },
	});
	const first = await api<{ link: string }>(`/users/${created.body.id}/reset`, { method: "POST" });
	const second = await api<{ link: string }>(`/users/${created.body.id}/reset`, { method: "POST" });
	const call = (link: string) => api(invitePath(link), { method: "POST", token: null, body: { password } });
	assert.equal((await call(first.body.link)).status, 410);
	assert.equal((await call(second.body.link)).status, 200);
	assert.equal((await call(first.body.link)).status, 410);
	assert.equal((await call(created.body.link)).status, 410);
	assert.equal(
		(
			await oneRow<{ n: number }>(
				"SELECT count(*) AS n FROM invites WHERE user_id = ? AND used_at IS NULL",
				created.body.id,
			)
		).n,
		0,
	);
});

test("disabling a member permanently revokes its reset link", async () => {
	const user = await member("viewer");
	const reset = await api<{ link: string }>(`/users/${user.id}/reset`, { method: "POST" });
	await api(`/users/${user.id}`, { method: "PATCH", body: { disabled: true } });
	const response = await api(invitePath(reset.body.link), { method: "POST", token: null, body: { password } });
	assert.equal(response.status, 410);
	assert.notEqual(
		(
			await oneRow<{ used_at: number | null }>(
				"SELECT used_at FROM invites WHERE user_id = ? AND purpose = 'reset'",
				user.id,
			)
		).used_at,
		null,
	);
	await api(`/users/${user.id}`, { method: "PATCH", body: { disabled: false } });
	assert.equal(
		(await api(invitePath(reset.body.link), { method: "POST", token: null, body: { password } })).status,
		410,
	);
});

test("without an admin token the last enabled owner cannot be disabled or demoted", async () => {
	const owner = await member("owner");
	const { results: others } = await env.DB.prepare(
		"SELECT id FROM users WHERE role = 'owner' AND disabled_at IS NULL AND id <> ?",
	)
		.bind(owner.id)
		.all<{ id: string }>();
	await env.DB.prepare("UPDATE users SET disabled_at = 1 WHERE role = 'owner' AND id <> ?").bind(owner.id).run();
	try {
		for (const body of [{ disabled: true }, { role: "viewer" }]) {
			// R16 blocks API tokens at the route. Exercise the last-owner storage guard directly.
			await assert.rejects(
				updateUser({
					req: new Request(`http://x/api/users/${owner.id}`, { method: "PATCH", body: JSON.stringify(body) }),
					env: { ...env, ADMIN_TOKEN: "" },
					url: new URL(`http://x/api/users/${owner.id}`),
					params: { user: owner.id },
					p: { kind: "user", id: "other-owner", name: "Owner", role: "owner", games: "*", write: true },
					game: null,
				}),
				(error: unknown) =>
					error instanceof HttpError && error.status === 409 && error.message === "Keep at least one enabled owner.",
			);
		}
		assert.deepEqual(await oneRow("SELECT role, disabled_at FROM users WHERE id = ?", owner.id), {
			role: "owner",
			disabled_at: null,
		});
	} finally {
		for (const other of others)
			await env.DB.prepare("UPDATE users SET disabled_at = NULL WHERE id = ?").bind(other.id).run();
	}
});

test("promoting an invited viewer revokes the scoped admin's old invite", async () => {
	const owner = await member("owner");
	const admin = await member("admin", ["A"]);
	const invited = await api<Invitation>("/users", {
		...admin,
		method: "POST",
		body: { email: `${crypto.randomUUID()}@example.test`, name: "Viewer", role: "viewer", games: ["A"] },
	});
	assert.equal(invited.status, 201);
	assert.equal(
		(await api(`/users/${invited.body.id}`, { ...owner, method: "PATCH", body: { role: "owner" } })).status,
		200,
	);
	const response = await api(invitePath(invited.body.link), { method: "POST", token: null, body: { password } });
	assert.equal(response.status, 410);
	assert.deepEqual(response.body, { error: "This link has expired. Ask for a new one." });
});

test("changes to an issuer revoke held peer resets and invites for others", async () => {
	const owner = await member("owner");
	for (const body of [{ role: "viewer" }, { games: ["B"] }, { disabled: true }]) {
		const issuer = await member("admin", ["A"]);
		const peer = await member("admin", ["A"]);
		const reset = await api<{ link: string }>(`/users/${peer.id}/reset`, { ...issuer, method: "POST" });
		assert.equal(reset.status, 200);
		const invited = await api<Invitation>("/users", {
			...issuer,
			method: "POST",
			body: { email: `${crypto.randomUUID()}@example.test`, name: "Viewer", role: "viewer", games: ["A"] },
		});
		assert.equal(invited.status, 201);
		assert.equal((await api(`/users/${issuer.id}`, { ...owner, method: "PATCH", body })).status, 200);
		for (const link of [reset.body.link, invited.body.link]) {
			const response = await api(invitePath(link), { method: "POST", token: null, body: { password } });
			assert.equal(response.status, 410);
			assert.deepEqual(response.body, { error: "This link has expired. Ask for a new one." });
		}
		assert.equal(
			(
				await oneRow<{ n: number }>(
					"SELECT count(*) AS n FROM invites WHERE issued_by = ? AND used_at IS NULL",
					issuer.id,
				)
			).n,
			0,
		);
	}
});

test("acceptance checks the issuer's current existence, enabled state, role and games", async () => {
	for (const change of ["role = 'viewer'", "games = '[\"B\"]'", "games = '{}'", "disabled_at = 1", "delete"]) {
		const issuer = await member("admin", ["A"]);
		const peer = await member("admin", ["A"]);
		const reset = await api<{ link: string }>(`/users/${peer.id}/reset`, { ...issuer, method: "POST" });
		assert.equal(reset.status, 200);
		assert.equal(
			(
				await oneRow<{ issued_by: string }>(
					"SELECT issued_by FROM invites WHERE user_id = ? AND purpose = 'reset'",
					peer.id,
				)
			).issued_by,
			issuer.id,
		);
		// Direct storage changes leave the link unused, exercising acceptance independently of PATCH revocation.
		await env.DB.prepare(
			change === "delete" ? "DELETE FROM users WHERE id = ?" : `UPDATE users SET ${change} WHERE id = ?`,
		)
			.bind(issuer.id)
			.run();
		const before = await oneRow("SELECT pw_hash, gen FROM users WHERE id = ?", peer.id);
		const response = await api(invitePath(reset.body.link), { method: "POST", token: null, body: { password } });
		assert.equal(response.status, 410);
		assert.deepEqual(response.body, { error: "This link has expired. Ask for a new one." });
		assert.deepEqual(await oneRow("SELECT pw_hash, gen FROM users WHERE id = ?", peer.id), before);
		assert.notEqual(
			(
				await oneRow<{ used_at: number | null }>(
					"SELECT used_at FROM invites WHERE user_id = ? AND purpose = 'reset'",
					peer.id,
				)
			).used_at,
			null,
		);
	}
});

test("admin-token links survive unrelated changes and owner issuers contain every game", async () => {
	const issuer = await member("admin", ["A"]);
	const target = await member("admin", ["B"]);
	const reset = await api<{ link: string }>(`/users/${target.id}/reset`, { method: "POST" });
	assert.equal(reset.status, 200);
	assert.equal(
		(
			await oneRow<{ issued_by: string | null }>(
				"SELECT issued_by FROM invites WHERE user_id = ? AND purpose = 'reset'",
				target.id,
			)
		).issued_by,
		null,
	);
	assert.equal((await api(`/users/${issuer.id}`, { method: "PATCH", body: { role: "viewer" } })).status, 200);
	assert.equal(
		(await api(invitePath(reset.body.link), { method: "POST", token: null, body: { password } })).status,
		200,
	);
	const owner = await member("owner");
	const owned = await api<{ link: string }>(`/users/${target.id}/reset`, { ...owner, method: "POST" });
	assert.equal(owned.status, 200);
	assert.equal(
		(await api(invitePath(owned.body.link), { method: "POST", token: null, body: { password } })).status,
		200,
	);
});

test("API tokens cannot manage members, whether unowned owner or owned admin", async () => {
	const admin = await member("admin", ["A"]);
	const target = await member("viewer", ["A"]);
	for (const caller of [
		{ auth: {}, role: "owner", games: "*" },
		{ auth: admin, role: "admin", games: ["A"] },
	]) {
		const minted = await api<Minted>("/tokens", {
			...caller.auth,
			method: "POST",
			body: { name: "Agent", role: caller.role, games: caller.games, write: true },
		});
		assert.equal(minted.status, 201);
		const before = await oneRow("SELECT role, games, gen, disabled_at FROM users WHERE id = ?", target.id);
		const email = `${crypto.randomUUID()}@example.test`;
		for (const [path, method, body] of [
			["/users", "POST", { email, name: "Refused", role: "viewer", games: ["A"] }],
			[`/users/${target.id}`, "PATCH", { disabled: true }],
			[`/users/${target.id}/reset`, "POST", {}],
		] as const) {
			const response = await api(path, { token: minted.body.token, method, body });
			assert.equal(response.status, 403);
			assert.deepEqual(response.body, { error: "Manage members while signed in." });
		}
		assert.deepEqual(await oneRow("SELECT role, games, gen, disabled_at FROM users WHERE id = ?", target.id), before);
		assert.equal((await oneRow<{ n: number }>("SELECT count(*) AS n FROM users WHERE email = ?", email)).n, 0);
		assert.equal(
			(
				await oneRow<{ n: number }>(
					"SELECT count(*) AS n FROM invites WHERE user_id = ? AND purpose = 'reset'",
					target.id,
				)
			).n,
			0,
		);
		assert.equal((await api("/users", { token: minted.body.token })).status, 200);
		const listed = await api<{ tokens: { id: string }[] }>("/tokens", { token: minted.body.token });
		assert.equal(listed.status, 200);
		assert.ok(listed.body.tokens.some((t) => t.id === minted.body.id));
		assert.equal((await api(`/tokens/${minted.body.id}`, { token: minted.body.token, method: "DELETE" })).status, 200);
	}
});

test("a demoted issuer cannot redeem a link even when it still contains the viewer", async () => {
	const issuer = await member("admin", ["A"]);
	const target = await member("viewer", ["A"]);
	const reset = await api<{ link: string }>(`/users/${target.id}/reset`, { ...issuer, method: "POST" });
	assert.equal(reset.status, 200);
	// Bypass PATCH revocation; viewer still contains viewer, but cannot manage the team.
	await env.DB.prepare("UPDATE users SET role = 'viewer' WHERE id = ?").bind(issuer.id).run();
	const before = await oneRow("SELECT pw_hash, pw_salt, gen FROM users WHERE id = ?", target.id);
	const response = await api(invitePath(reset.body.link), {
		method: "POST",
		token: null,
		body: { password: "replacement password" },
	});
	assert.equal(response.status, 410);
	assert.deepEqual(response.body, { error: "This link has expired. Ask for a new one." });
	assert.deepEqual(await oneRow("SELECT pw_hash, pw_salt, gen FROM users WHERE id = ?", target.id), before);
	assert.notEqual(
		(
			await oneRow<{ used_at: number | null }>(
				"SELECT used_at FROM invites WHERE user_id = ? AND purpose = 'reset'",
				target.id,
			)
		).used_at,
		null,
	);
});

test("acceptance refuses a directly disabled member without changing its password", async () => {
	const target = await member("viewer", ["A"]);
	const reset = await api<{ link: string }>(`/users/${target.id}/reset`, { method: "POST" });
	assert.equal(reset.status, 200);
	const before = await oneRow("SELECT pw_hash, pw_salt, gen FROM users WHERE id = ?", target.id);
	// Leave the link unused to exercise the disabled_at acceptance guard.
	await env.DB.prepare("UPDATE users SET disabled_at = 1 WHERE id = ?").bind(target.id).run();
	assert.equal(
		(
			await oneRow<{ used_at: number | null }>(
				"SELECT used_at FROM invites WHERE user_id = ? AND purpose = 'reset'",
				target.id,
			)
		).used_at,
		null,
	);
	const response = await api(invitePath(reset.body.link), {
		method: "POST",
		token: null,
		body: { password: "replacement password" },
	});
	assert.equal(response.status, 410);
	assert.deepEqual(response.body, { error: "This link has expired. Ask for a new one." });
	assert.deepEqual(await oneRow("SELECT pw_hash, pw_salt, gen FROM users WHERE id = ?", target.id), before);
});

test("owners and the admin token can repair malformed stored member scopes", async () => {
	const owner = await member("owner");
	for (const caller of [owner, {}]) {
		const target = await member("viewer", ["A"]);
		await env.DB.prepare("UPDATE users SET games = '{}' WHERE id = ?").bind(target.id).run();
		assert.equal(
			(await api(`/users/${target.id}`, { ...caller, method: "PATCH", body: { games: ["A"] } })).status,
			200,
		);
		assert.equal((await oneRow<{ games: string }>("SELECT games FROM users WHERE id = ?", target.id)).games, '["A"]');
	}
});

test("each member access change consumes both outstanding invites and resets", async () => {
	for (const body of [{ role: "editor" }, { games: ["B"] }, { disabled: true }]) {
		const target = await api<Invitation>("/users", {
			method: "POST",
			body: { email: `${crypto.randomUUID()}@example.test`, name: "Pending", role: "viewer", games: ["A"] },
		});
		assert.equal(target.status, 201);
		const reset = await api<{ link: string }>(`/users/${target.body.id}/reset`, { method: "POST" });
		assert.equal(reset.status, 200);
		assert.equal((await api(`/users/${target.body.id}`, { method: "PATCH", body })).status, 200);
		assert.equal(
			(
				await oneRow<{ n: number }>(
					"SELECT count(*) AS n FROM invites WHERE user_id = ? AND used_at IS NULL",
					target.body.id,
				)
			).n,
			0,
		);
		for (const link of [target.body.link, reset.body.link]) {
			const response = await api(invitePath(link), { method: "POST", token: null, body: { password } });
			assert.equal(response.status, 410);
			assert.deepEqual(response.body, { error: "This link has expired. Ask for a new one." });
		}
	}
});

test("acceptance compares the issuer with the target's current role and games", async () => {
	for (const change of ["role = 'owner'", "games = '*'", "games = '[\"B\"]'", "games = '{}'"]) {
		const issuer = await member("admin", ["A"]);
		const target = await member("viewer", ["A"]);
		const reset = await api<{ link: string }>(`/users/${target.id}/reset`, { ...issuer, method: "POST" });
		assert.equal(reset.status, 200);
		await env.DB.prepare(`UPDATE users SET ${change} WHERE id = ?`).bind(target.id).run();
		const response = await api(invitePath(reset.body.link), { method: "POST", token: null, body: { password } });
		assert.equal(response.status, 410);
		assert.deepEqual(response.body, { error: "This link has expired. Ask for a new one." });
		assert.notEqual(
			(
				await oneRow<{ used_at: number | null }>(
					"SELECT used_at FROM invites WHERE user_id = ? AND purpose = 'reset'",
					target.id,
				)
			).used_at,
			null,
		);
	}
});

// A principal the guards must refuse, though authenticate() never builds one for these routes.
const share = { kind: "share", id: null, name: "Share", role: "owner", games: "*", write: true } as const;

test("a share principal can't create tokens or manage members", async () => {
	await assert.rejects(
		createToken({
			req: new Request("http://x/api/tokens", {
				method: "POST",
				body: JSON.stringify({ name: "Minted", role: "viewer", games: ["A"], write: false }),
			}),
			env,
			url: new URL("http://x/api/tokens"),
			params: {},
			p: share,
			game: null,
		}),
		(error: unknown) =>
			error instanceof HttpError && error.status === 403 && error.message === "Create tokens while signed in.",
	);
	for (const kind of ["share", "api_token"] as const)
		assert.equal(managesTeamWhileSignedIn({ ...share, kind }, "manage_team", "POST"), false, kind);
	for (const kind of ["user", "admin_token"] as const)
		assert.equal(managesTeamWhileSignedIn({ ...share, kind }, "manage_team", "POST"), true, kind);
	assert.equal(managesTeamWhileSignedIn(share, "manage_team", "GET"), true, "reading is not managing");
	assert.equal(managesTeamWhileSignedIn(share, "read", "POST"), true, "other routes have their own rules");
});

test("an owner's access is every game, for members and tokens", async () => {
	const refusal = { error: "Owners have access to every game." };
	const invite = (games: unknown) =>
		api("/users", {
			method: "POST",
			body: { email: `${crypto.randomUUID()}@example.test`, name: "Owner", role: "owner", games },
		});
	const first = await invite(["A"]);
	assert.equal(first.status, 400);
	assert.deepEqual(first.body, refusal);
	assert.equal((await invite("*")).status, 201);
	const viewer = await member("viewer", ["A"]);
	const both = await api(`/users/${viewer.id}`, { method: "PATCH", body: { role: "owner", games: ["A"] } });
	assert.equal(both.status, 400);
	assert.deepEqual(both.body, refusal);
	assert.deepEqual(await oneRow("SELECT role, games FROM users WHERE id = ?", viewer.id), {
		role: "viewer",
		games: '["A"]',
	});
	const promoted = await api(`/users/${viewer.id}`, { method: "PATCH", body: { role: "owner" } });
	assert.equal(promoted.status, 200);
	assert.deepEqual(await oneRow("SELECT role, games FROM users WHERE id = ?", viewer.id), {
		role: "owner",
		games: "*",
	});
	const token = (games: unknown) =>
		api("/tokens", { method: "POST", body: { name: "Owner token", role: "owner", games, write: true } });
	const scoped = await token(["A"]);
	assert.equal(scoped.status, 400);
	assert.deepEqual(scoped.body, refusal);
	assert.equal((await token("*")).status, 201);
});

test("sign-in and invitations say when ADMIN_TOKEN is not set, and change nothing", async () => {
	const created = await api<Invitation>("/users", {
		method: "POST",
		body: { email: `${crypto.randomUUID()}@example.test`, name: "Waiting", role: "viewer", games: ["A"] },
	});
	const bare = { ...env, ADMIN_TOKEN: "" };
	const post = (path: string, body: unknown) =>
		handle(new Request(`http://x/api${path}`, { method: "POST", body: JSON.stringify(body) }), bare);
	const login = await post("/login", { email: "someone@example.test", password });
	assert.equal(login.status, 503);
	assert.deepEqual(await login.json(), { error: "Set ADMIN_TOKEN to enable sign-in." });
	const before = await oneRow("SELECT pw_hash, gen FROM users WHERE id = ?", created.body.id);
	const accepted = await post(invitePath(created.body.link), { password });
	assert.equal(accepted.status, 503);
	assert.deepEqual(await accepted.json(), { error: "Set ADMIN_TOKEN to enable sign-in." });
	assert.deepEqual(await oneRow("SELECT pw_hash, gen FROM users WHERE id = ?", created.body.id), before);
	assert.equal(
		(await api(invitePath(created.body.link), { method: "POST", token: null, body: { password } })).status,
		200,
		"the link is still unused",
	);
});

// With Email Service ready (a binding and a From address), invite and reset links also go by email. The link is still
// returned, so it can be sent by hand, and a send that fails never fails the invite.
async function mailReady(t: TestContext, send: (m: EmailMessageBuilder) => void) {
	const binding: SendEmail = {
		send: async (m: EmailMessage | EmailMessageBuilder): Promise<EmailSendResult> => {
			if ("subject" in m) send(m);
			return { messageId: "m" };
		},
	};
	Object.assign(env, { EMAIL: binding });
	await putSetting(env.DB, "mail:from", "maywind@team.example");
	t.after(async () => {
		Reflect.deleteProperty(env, "EMAIL");
		await putSetting(env.DB, "mail:from", null);
	});
}

test("with mail ready, invite and reset links are also emailed, and still returned", async (t) => {
	const sent: EmailMessageBuilder[] = [];
	await mailReady(t, (m) => sent.push(m));
	const created = await api<Invitation & { emailed: boolean }>("/users", {
		method: "POST",
		body: { email: "mailed@example.test", name: "Mailed <b>", role: "viewer", games: ["A"] },
	});
	assert.equal(created.status, 201);
	assert.equal(created.body.emailed, true);
	assert.match(created.body.link, /#\/invite\/[0-9a-f]{48}$/);
	assert.equal(sent.length, 1);
	assert.equal(sent[0].from, "maywind@team.example");
	assert.deepEqual(sent[0].to, ["mailed@example.test"]);
	assert.ok((sent[0].text ?? "").includes(created.body.link));
	assert.ok((sent[0].html ?? "").includes(created.body.link));
	assert.ok(!(sent[0].html ?? "").includes("<b>"), "names are escaped");
	const reset = await api<{ link: string; emailed: boolean }>(`/users/${created.body.id}/reset`, { method: "POST" });
	assert.equal(reset.status, 200);
	assert.equal(reset.body.emailed, true);
	assert.equal(sent.length, 2);
	assert.ok((sent[1].text ?? "").includes(reset.body.link));
});

test("an invite still succeeds when the mail send throws", async (t) => {
	await mailReady(t, () => {
		throw Object.assign(new Error("refused"), { code: "E_RECIPIENT_PLAN_RESTRICTED" });
	});
	const created = await api<Invitation & { emailed: boolean }>("/users", {
		method: "POST",
		body: { email: "unmailed@example.test", name: "Unmailed", role: "viewer", games: ["A"] },
	});
	assert.equal(created.status, 201);
	assert.equal(created.body.emailed, false);
	assert.match(created.body.link, /#\/invite\/[0-9a-f]{48}$/);
	const accepted = await api(invitePath(created.body.link), { method: "POST", token: null, body: { password } });
	assert.equal(accepted.status, 200);
});

test("without mail, invites are not emailed and say so", async () => {
	const created = await api<Invitation & { emailed: boolean }>("/users", {
		method: "POST",
		body: { email: "nomail@example.test", name: "No mail", role: "viewer", games: ["A"] },
	});
	assert.equal(created.status, 201);
	assert.equal(created.body.emailed, false);
});

test("a member changes their own password with the current one, which signs out their other devices", async () => {
	const { id, ...me } = await member("viewer");
	const other = { cookie: `__Host-mw_session=${await userSession(env, id, 1)}` };
	const change = (body: Record<string, unknown>) =>
		api<{ error?: string }>("/me/password", { ...me, method: "POST", body });
	const next = "another long password";

	const wrong = await change({ current_password: "not my password", password: next });
	assert.equal(wrong.status, 403, "not 401, which would send the app back to sign-in");
	assert.deepEqual(wrong.body, { error: "That isn't your current password." });
	assert.equal((await change({ password: next })).status, 400);
	assert.equal((await change({ current_password: password, password: "short" })).status, 400);
	assert.equal((await change({ current_password: password, password: "password1234" })).status, 400, "too common");
	assert.equal((await api("/me", me)).status, 200, "nothing changed yet");

	const reset = await api<Invitation>(`/users/${id}/reset`, { method: "POST" });
	const changed = await change({ current_password: password, password: next });
	assert.equal(changed.status, 200);
	assert.equal((await api("/me", me)).status, 401, "the old session is over");
	assert.equal((await api("/me", { token: null, headers: other })).status, 401);
	const cookie = changed.headers.get("set-cookie")!.split(";")[0];
	assert.equal((await api("/me", { token: null, headers: { cookie } })).status, 200, "this browser stays signed in");
	assert.equal(
		(await api(invitePath(reset.body.link), { method: "POST", token: null, body: { password } })).status,
		410,
		"an unused reset link stops working",
	);
	const logged = await oneRow<{ detail: string }>("SELECT detail FROM audit WHERE action = 'member.password'");
	assert.doesNotMatch(logged.detail, /password/);
});

test("only a signed-in member has a password to change, and guesses at the current one are limited", async () => {
	const body = { current_password: password, password: "another long password" };
	const admin = await api<{ error: string }>("/me/password", { method: "POST", body });
	assert.equal(admin.status, 403);
	assert.match(admin.body.error, /while signed in/);
	const { id: _, ...me } = await member("viewer");
	// Without the binding, as on celld: its minute ends with the clock's, which could fall between two guesses.
	const bindings = { ...env, LOGIN_LIMITER: undefined } as unknown as Env;
	const statuses: number[] = [];
	for (let i = 0; i < 11; i++) {
		const guess = JSON.stringify({ ...body, current_password: `guess ${i}` });
		const req = new Request("http://x/api/me/password", { method: "POST", headers: me.headers, body: guess });
		statuses.push((await handle(req, bindings)).status);
	}
	assert.deepEqual(statuses, [...Array<number>(10).fill(403), 429]);
});

test("an invite refuses a common password, whatever its case, and the link still works", async () => {
	const created = await api<Invitation>("/users", {
		method: "POST",
		body: { email: "common@example.test", name: "Common", role: "viewer", games: ["A"] },
	});
	for (const common of ["123456789012", "password1234", "PasswordPassword", "qwertyuiop123"]) {
		const reply = await api<{ error: string }>(invitePath(created.body.link), {
			method: "POST",
			token: null,
			body: { password: common },
		});
		assert.equal(reply.status, 400, common);
		assert.match(reply.body.error, /common/);
	}
	const ok = await api(invitePath(created.body.link), { method: "POST", token: null, body: { password } });
	assert.equal(ok.status, 200);
});
