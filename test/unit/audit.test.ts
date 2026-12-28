import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, mock, test } from "node:test";
import { audit, listAudit } from "../../src/audit.ts";
import type { Principal } from "../../src/auth.ts";
import { userSession } from "../../src/auth.ts";
import { ROUTES } from "../../src/routes.ts";
import { api, call, env, handle, oneRow, useWorker } from "../worker.ts";

type Entry = {
	id: number;
	actor: string;
	actor_kind: string;
	game: string | null;
	action: string;
	target: string | null;
	detail: Record<string, unknown> | null;
};
type Page = { entries: Entry[]; next: number | null };

// POSTs that change nothing. The agent's chat only counts today's messages (ai_usage, shown in Settings → AI), and its
// body is a conversation, which the audit log (it keeps the request body as detail) must not copy.
const READS = new Set(["POST /games/:game/agent"]);

test("every non-GET, non-public route has an audit label", () => {
	for (const route of ROUTES)
		if (route.method !== "GET" && route.need !== "public" && !READS.has(`${route.method} ${route.path}`))
			assert.ok(route.audit, `${route.method} ${route.path} needs an audit label`);
});

// dispatch logs that one id as the entry's target.
test("an audited route's address names at most one thing besides the game and the install", () => {
	for (const route of ROUTES.filter((r) => r.audit)) {
		const ids = [...route.path.matchAll(/:(\w+)/g)].map((m) => m[1]).filter((id) => id !== "game" && id !== "install");
		assert.ok(ids.length <= 1, `${route.method} ${route.path}`);
	}
});

test("audit helper redacts secrets, bounds detail, records actors and scopes paginated history", async () => {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(readFileSync("migrations/0004_accounts.sql", "utf8"));
	const statement = (sql: string, values: SQLInputValue[] = []) => ({
		bind: (...next: SQLInputValue[]) => statement(sql, next),
		run: async () => sqlite.prepare(sql).run(...values),
		all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
	});
	// This SQLite stand-in implements only prepare/bind/run/all, the D1 surface used by audit.ts.
	const db = { prepare: (sql: string) => statement(sql) } as unknown as D1Database;
	const admin: Principal = { kind: "admin_token", id: null, name: "Admin", role: "owner", games: "*", write: true };
	const scoped: Principal = { ...admin, kind: "user", id: "member", role: "admin", games: ["A"] };
	try {
		await audit(db, admin, "config.publish", "A", null, {
			password: "secret",
			current_password: "secret",
			token: "secret",
			nested: [{ access_token: "secret", pw_hash: "secret", safe: 1 }],
			version: 1,
		});
		await audit(db, scoped, "game.rename", "A", null, { name: "New name" });
		await audit(db, { ...admin, kind: "api_token", id: "agent" }, "config.publish", "B", null, {
			values: { large: "é".repeat(1500) },
			version: 2,
		});
		await audit(db, admin, "member.update", null, "member");
		const all = await listAudit(db, admin, {});
		assert.equal(all.entries.length, 4);
		assert.equal(all.next, null);
		assert.deepEqual(all.entries[3].detail, { nested: [{ safe: 1 }], version: 1 });
		assert.deepEqual(all.entries[1].detail, { version: 2, truncated: true });
		assert.equal(all.entries[1].actor, "agent");
		assert.equal(all.entries[1].actor_kind, "api_token");
		assert.equal(all.entries[0].target, "member");
		const visible = await listAudit(db, scoped, { limit: "1" });
		assert.equal(visible.entries[0].actor, "member");
		assert.equal(visible.next, visible.entries[0].id);
		const older = await listAudit(db, scoped, { before: String(visible.next) });
		assert.equal(older.entries.length, 1);
		assert.equal(older.entries[0].actor, "admin_token");
		assert.equal(older.next, null);
		assert.deepEqual((await listAudit(db, scoped, { game: "B" })).entries, []);
		assert.deepEqual((await listAudit(db, { ...scoped, games: [] }, {})).entries, []);
		assert.equal((await listAudit(db, { ...scoped, role: "owner" }, {})).entries.length, 4);
		assert.equal((await listAudit(db, { ...scoped, games: "*" }, {})).entries.length, 4);
		assert.equal((await listAudit(db, admin, { actor: "agent" })).entries.length, 1);
		for (const filters of [{ before: "bad" }, { limit: "0" }, { limit: "1.5" }])
			await assert.rejects(listAudit(db, admin, filters));
		for (let i = 0; i < 201; i++) await audit(db, admin, "game.rename", "A", null);
		assert.equal((await listAudit(db, admin, {})).entries.length, 50);
		assert.equal((await listAudit(db, admin, { limit: "200" })).entries.length, 200);
		await assert.rejects(listAudit(db, admin, { limit: "201" }), { status: 400, message: "limit must be 1 to 200." });

		await audit(db, admin, "config.publish", "A", null, {
			version: 3,
			first: "x".repeat(195),
			large: "x".repeat(2100),
			second: "é".repeat(95),
			["x".repeat(1900)]: 0,
			last: 1,
		});
		assert.deepEqual((await listAudit(db, admin, {})).entries[0].detail, {
			first: "x".repeat(195),
			second: "é".repeat(95),
			truncated: true,
			version: 3,
		});
		await audit(db, admin, "config.publish", "A", null, { version: 4, ["x".repeat(2040)]: 0, large: "x".repeat(2100) });
		assert.deepEqual((await listAudit(db, admin, {})).entries[0].detail, { truncated: true, version: 4 });
		await audit(db, admin, "config.publish", "A", null, {
			...Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`junk${i}`, i])),
			version: 5,
		});
		const padded = sqlite.prepare("SELECT detail FROM audit ORDER BY id DESC LIMIT 1").get();
		assert.ok(padded);
		assert.equal(typeof padded.detail, "string");
		assert.ok(new TextEncoder().encode(String(padded.detail)).length <= 2048);
		const paddedDetail = (await listAudit(db, admin, {})).entries[0].detail;
		assert.equal(paddedDetail?.truncated, true);
		assert.equal(paddedDetail?.version, 5);
	} finally {
		sqlite.close();
	}
});

describe("audit log", () => {
	useWorker();
	const rows = async () => (await api<Page>("/audit")).body.entries;
	const publish = (values: Record<string, unknown> = {}) =>
		api<{ version: number }>("/games/A/config", { method: "PUT", body: { values } });

	test("publishing config writes one audit row with actor, game and version", async () => {
		const before = (await rows()).length;
		const result = await publish({ speed: 2 });
		assert.equal(result.status, 200);
		const entries = await rows();
		assert.equal(entries.length, before + 1);
		assert.equal(entries[0].actor, "admin_token");
		assert.equal(entries[0].actor_kind, "admin_token");
		assert.equal(entries[0].action, "config.publish");
		assert.equal(entries[0].game, "A");
		assert.equal(entries[0].detail?.version, result.body.version);
	});

	test("a refused write writes nothing", async () => {
		const before = await rows();
		assert.equal((await api("/games/A/config", { method: "PUT", token: "wrong", body: { values: {} } })).status, 401);
		assert.equal((await api("/games/A/config", { method: "PUT", body: { values: [] } })).status, 400);
		assert.deepEqual(await rows(), before);
	});

	test("passwords and tokens never reach the audit table", async () => {
		const password = "private password 12345";
		const created = await api<{ id: string; link: string }>("/users", {
			method: "POST",
			body: {
				email: "audit@example.test",
				name: "Audit",
				role: "viewer",
				games: "*",
				password,
				token: "secret-token",
				nested: [{ access_token: "nested-token", pw_hash: "secret-hash", safe: true }],
			},
		});
		assert.equal(created.status, 201);
		const minted = await api<{ token: string }>("/tokens", {
			method: "POST",
			body: {
				name: "Audit",
				role: "viewer",
				games: "*",
				write: false,
			},
		});
		assert.equal(minted.status, 201);
		const raw = JSON.stringify((await env.DB.prepare("SELECT detail FROM audit").all()).results);
		for (const secret of [
			password,
			"secret-token",
			"nested-token",
			"secret-hash",
			created.body.link,
			minted.body.token,
		])
			assert.ok(!raw.includes(secret));
		assert.deepEqual((await rows()).find((e) => e.action === "member.invite")?.detail?.nested, [{ safe: true }]);
	});

	test("MCP config change is audited as mcp.update_game_config", async () => {
		const current = await api<{ version: number }>("/games/A/config");
		const result = await call("update_game_config", {
			game: "A",
			expected_version: current.body.version,
			set: { speed: 3 },
		});
		assert.ok(!result.isError);
		const entry = (await rows())[0];
		assert.equal(entry.action, "mcp.update_game_config");
		assert.equal(entry.game, "A");
		assert.equal(entry.actor, "admin_token");
	});

	test("a scoped admin sees only its games' rows", async () => {
		await publish();
		await api("/games/B/config", { method: "PUT", body: { values: {} } });
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, games, created_at) VALUES ('audit-admin', 'scoped-audit@example.test', 'Admin', 'admin', '[\"A\"]', 0)",
		).run();
		const auth = { token: null, headers: { cookie: `__Host-mw_session=${await userSession(env, "audit-admin", 0)}` } };
		const page = await api<Page>("/audit", auth);
		assert.equal(page.status, 200);
		assert.ok(page.body.entries.length > 0);
		assert.ok(page.body.entries.every((e) => e.game === "A"));
		assert.deepEqual((await api<Page>("/audit?game=B", auth)).body.entries, []);
	});

	test("member.accept is written on invite acceptance", async () => {
		const invited = await api<{ id: string; link: string }>("/users", {
			method: "POST",
			body: {
				email: "accept-audit@example.test",
				name: "Accept",
				role: "viewer",
				games: ["A"],
			},
		});
		const path = `/invites/${invited.body.link.split("/invite/")[1]}`;
		const password = "long enough password";
		assert.equal((await api(path, { method: "POST", token: null, body: { password } })).status, 200);
		const raw = JSON.stringify((await env.DB.prepare("SELECT * FROM audit").all()).results);
		assert.ok(!raw.includes(password));
		const entry = (await rows())[0];
		assert.equal(entry.action, "member.accept");
		assert.equal(entry.actor, invited.body.id);
		assert.equal(entry.actor_kind, "user");
		assert.equal(entry.target, invited.body.id);
		assert.equal(entry.game, null);
	});

	test("an audit insert failure doesn't fail the request", async () => {
		const errors = mock.method(console, "error", () => {});
		// Only the audit prepare fails; all other operations use the real test database.
		const db: D1Database = Object.assign({}, env.DB, {
			prepare(sql: string) {
				if (sql.startsWith("INSERT INTO audit")) throw new Error("audit unavailable");
				return env.DB.prepare(sql);
			},
		});
		try {
			const response = await handle(
				new Request("http://x/api/games/A", {
					method: "PATCH",
					headers: { authorization: "Bearer s3cret" },
					body: JSON.stringify({ name: "Renamed" }),
				}),
				{ ...env, DB: db },
			);
			assert.equal(response.status, 200);
			assert.equal((await oneRow<{ name: string }>("SELECT name FROM projects WHERE id = 'A'")).name, "Renamed");
			assert.equal(errors.mock.callCount(), 1);
			assert.equal(JSON.parse(String(errors.mock.calls[0].arguments[0])).message, "audit error");
		} finally {
			errors.mock.restore();
		}
	});

	test("user and API-token writes keep their own actor ids and route targets", async () => {
		const auth = { token: null, headers: { cookie: `__Host-mw_session=${await userSession(env, "audit-admin", 0)}` } };
		assert.equal((await api("/games/A", { ...auth, method: "PATCH", body: { name: "Member rename" } })).status, 200);
		assert.equal((await rows())[0].actor, "audit-admin");
		assert.equal((await rows())[0].actor_kind, "user");
		const minted = await api<{ id: string; token: string }>("/tokens", {
			method: "POST",
			body: {
				name: "Audit writer",
				role: "admin",
				games: ["A"],
				write: true,
			},
		});
		assert.equal(minted.status, 201);
		assert.equal(
			(await api("/games/A/config", { method: "PUT", token: minted.body.token, body: { values: {} } })).status,
			200,
		);
		assert.equal((await rows())[0].actor, minted.body.id);
		assert.equal((await rows())[0].actor_kind, "api_token");
		assert.equal((await api(`/tokens/${minted.body.id}`, { method: "DELETE" })).status, 200);
		assert.equal((await rows())[0].target, minted.body.id);
	});

	test("audit filters paginate newest first and bound the limit", async () => {
		const first = await api<Page>("/audit?game=A&actor=admin_token&limit=1");
		assert.equal(first.body.entries.length, 1);
		assert.equal(first.body.next, first.body.entries[0].id);
		const second = await api<Page>(`/audit?game=A&actor=admin_token&before=${first.body.next}&limit=200`);
		assert.ok(
			second.body.entries.every((e) => e.id < first.body.entries[0].id && e.game === "A" && e.actor === "admin_token"),
		);
		assert.equal((await api("/audit?before=bad")).status, 400);
		assert.equal((await api("/audit?limit=0")).status, 400);
		const oversized = await api<{ error: string }>("/audit?limit=201");
		assert.equal(oversized.status, 400);
		assert.equal(oversized.body.error, "limit must be 1 to 200.");
	});

	test("a config body with 5,000 short junk keys still stores a bounded audit row", async () => {
		const before = (await rows())[0].id;
		const result = await api<{ version: number }>("/games/A/config", {
			method: "PUT",
			body: { values: {}, ...Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`junk${i}`, i])) },
		});
		assert.equal(result.status, 200);
		const entry = (await rows())[0];
		assert.ok(entry.id > before);
		assert.equal(entry.action, "config.publish");
		assert.equal(entry.detail?.truncated, true);
		assert.equal(entry.detail?.version, result.body.version);
		const raw = await oneRow<{ detail: string }>("SELECT detail FROM audit WHERE id = ?", entry.id);
		assert.ok(new TextEncoder().encode(raw.detail).length <= 2048);
	});

	test("a config response with invalid JSON keeps its successful response", async () => {
		const route = ROUTES.find((r) => r.audit === "config.publish");
		assert.ok(route);
		const handler = mock.method(route, "handler", async () => new Response("published", { status: 202 }));
		try {
			const response = await handle(
				new Request("http://x/api/games/A/config", {
					method: "PUT",
					headers: { authorization: "Bearer s3cret" },
					body: JSON.stringify({ values: {} }),
				}),
				env,
			);
			assert.equal(response.status, 202);
			assert.equal(await response.text(), "published");
			assert.equal((await rows())[0].action, "config.publish");
		} finally {
			handler.mock.restore();
		}
	});

	test("large details drop large values and retain small fields and version", async () => {
		await publish({ large: "x".repeat(2100) });
		const detail = (await rows())[0].detail;
		assert.equal(detail?.truncated, true);
		assert.ok(!("values" in (detail ?? {})));
		assert.equal(typeof detail?.version, "number");
	});

	test("MCP setup is audited and its row survives game deletion", async () => {
		const result = await call<{ game: { id: string } }>("set_up_game", {
			name: "Audit setup",
			idempotency_key: "audit-setup-key",
		});
		assert.ok(!result.isError);
		const game = result.structuredContent.game.id;
		assert.equal((await rows())[0].action, "mcp.set_up_game");
		assert.equal((await api(`/games/${game}`, { method: "DELETE", body: { confirm: "Audit setup" } })).status, 200);
		const page = await api<Page>(`/audit?game=${game}`);
		assert.deepEqual(
			page.body.entries.map((e) => e.action),
			["game.delete", "mcp.set_up_game"],
		);
	});

	test("a creation records what it made, but never the token or the link", async () => {
		const made = await api<{ id: string }>("/games", { method: "POST", body: { name: "Audit created" } });
		assert.equal(made.status, 201);
		assert.deepEqual(
			(await rows())
				.filter((e) => e.action === "game.create")
				.slice(0, 1)
				.map((e) => [e.game, e.target]),
			[[made.body.id, null]],
		);
		const invite = await api<{ id: string; link: string }>("/users", {
			method: "POST",
			body: { email: "audited-invite@example.test", name: "Audited", role: "viewer", games: ["A"] },
		});
		assert.equal(invite.status, 201);
		const invited = (await rows())[0];
		assert.equal(invited.action, "member.invite");
		assert.equal(invited.target, invite.body.id);
		const minted = await api<{ id: string; token: string }>("/tokens", {
			method: "POST",
			body: { name: "Audited token", role: "viewer", games: ["A"], write: false },
		});
		assert.equal(minted.status, 201);
		const created = (await rows())[0];
		assert.equal(created.action, "token.create");
		assert.equal(created.target, minted.body.id);
		const demo = await api<{ id: string }>("/demo", { method: "POST", body: { part: 0 } });
		assert.equal(demo.status, 200);
		const loaded = (await rows())[0];
		assert.equal(loaded.action, "demo.load");
		assert.equal(loaded.game, demo.body.id);
		const stored = JSON.stringify((await env.DB.prepare("SELECT * FROM audit").all()).results);
		assert.ok(!stored.includes(minted.body.token));
		assert.ok(!stored.includes(invite.body.link));
		assert.ok(!stored.includes(invite.body.link.split("/").at(-1) ?? "missing"));
	});
});
