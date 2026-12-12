// Sign-in through Cloudflare Access (src/access.ts): the token Access adds to each request it lets through is checked
// against the team's published keys, and its email is a member, or the first owner of a deployment with none yet.
import assert from "node:assert/strict";
import { describe, type TestContext, test } from "node:test";
import { accessEmail, accessOn } from "../../src/access.ts";
import { authenticate, sessionValue, userSession } from "../../src/auth.ts";
import { env, handle, oneRow, useWorker } from "../worker.ts";

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
const part = (value: unknown) => b64url(enc.encode(JSON.stringify(value)));

const AUD = "aud-tag-0123456789";
let teams = 0;

/** A team of its own (so no other test's cached keys apply), its key pair, and what fetch answers for its certs. */
async function team(t: TestContext) {
	const domain = `team${++teams}.cloudflareaccess.com`;
	const pair = (await crypto.subtle.generateKey(
		{ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
	const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", alg: "RS256" };
	const published = { keys: [jwk] as object[] };
	const fetches: string[] = [];
	const original = globalThis.fetch;
	t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		if (!url.startsWith(`https://${domain}/`)) return original(input, init);
		fetches.push(url);
		return Response.json(published);
	});
	const sign = async (claims: Record<string, unknown>, header: Record<string, unknown> = {}) => {
		const body = `${part({ alg: "RS256", kid: "k1", typ: "JWT", ...header })}.${part({
			aud: [AUD],
			iss: `https://${domain}`,
			email: "Owner@Example.test",
			type: "app",
			iat: Math.floor(Date.now() / 1000),
			exp: Math.floor(Date.now() / 1000) + 600,
			...claims,
		})}`;
		const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, enc.encode(body));
		return `${body}.${b64url(new Uint8Array(sig))}`;
	};
	const on = { ...env, ACCESS_TEAM_DOMAIN: domain, ACCESS_AUD: AUD };
	const req = (jwt?: string, headers: Record<string, string> = {}) =>
		new Request("https://app.example.test/api/me", {
			headers: { ...(jwt ? { "cf-access-jwt-assertion": jwt } : {}), ...headers },
		});
	return { domain, pair, published, fetches, sign, on, req };
}

describe("Cloudflare Access", () => {
	useWorker();

	test("is on only when both the team domain and the audience tag are set", () => {
		assert.equal(accessOn(env), false);
		assert.equal(accessOn({ ...env, ACCESS_TEAM_DOMAIN: "x.cloudflareaccess.com", ACCESS_AUD: "" }), false);
		assert.equal(accessOn({ ...env, ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: AUD }), false);
		assert.equal(accessOn({ ...env, ACCESS_TEAM_DOMAIN: "x.cloudflareaccess.com", ACCESS_AUD: AUD }), true);
	});

	test("a token signed by the team's key for this application gives its email", async (t) => {
		const { sign, on, req, domain, fetches } = await team(t);
		assert.equal(await accessEmail(req(await sign({})), on), "owner@example.test");
		// The team domain may be written as an address.
		assert.equal(
			await accessEmail(req(await sign({})), { ...on, ACCESS_TEAM_DOMAIN: `https://${domain}/` }),
			"owner@example.test",
		);
		// The keys are fetched once and kept.
		assert.deepEqual(fetches, [`https://${domain}/cdn-cgi/access/certs`]);
		// Off, the same token means nothing.
		assert.equal(await accessEmail(req(await sign({})), env), null);
	});

	test("a token that isn't for this application, is out of date, or isn't signed by the team gives no one", async (t) => {
		const { sign, on, req, pair } = await team(t);
		const now = Math.floor(Date.now() / 1000);
		const good = await sign({});
		const [h, p] = good.split(".");
		const other = await team(t);
		for (const [why, jwt] of [
			["no token", undefined],
			["another application", await sign({ aud: ["someone-else"] })],
			["another team", await sign({ iss: "https://elsewhere.cloudflareaccess.com" })],
			["expired", await sign({ exp: now - 1 })],
			["not valid yet", await sign({ nbf: now + 600 })],
			["no expiry", await sign({ exp: undefined })],
			["a service token, which has no email", await sign({ email: undefined, common_name: "svc" })],
			["signed by another key", await other.sign({ iss: `https://${on.ACCESS_TEAM_DOMAIN}` })],
			["unsigned", `${part({ alg: "none", kid: "k1" })}.${p}.`],
			["an HMAC algorithm", await sign({}, { alg: "HS256" })],
			["a changed payload", `${h}.${part({ email: "intruder@example.test" })}.${good.split(".")[2]}`],
			["not a token", "a.b"],
			["garbage", "%%%.%%%.%%%"],
		] as const)
			assert.equal(await accessEmail(req(jwt), on), null, why);
		assert.ok(pair);
	});

	test("a key Access rotated in is fetched again, but an unknown key at most once a minute", async (t) => {
		const { sign, on, req, published, fetches, pair } = await team(t);
		assert.equal(await accessEmail(req(await sign({})), on), "owner@example.test");
		// The same key published under a new id, as a rotation would.
		published.keys = [{ ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k2", alg: "RS256" }];
		t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 61_000 });
		assert.equal(await accessEmail(req(await sign({}, { kid: "k2" })), on), "owner@example.test");
		assert.equal(fetches.length, 2);
		// Made-up key ids don't make every request fetch the keys.
		for (let i = 0; i < 5; i++) assert.equal(await accessEmail(req(await sign({}, { kid: `x${i}` })), on), null);
		assert.equal(fetches.length, 2);
	});

	test("keys that can't be fetched mean no one is signed in, not a server error", async (t) => {
		const { sign, on, req } = await team(t);
		t.mock.method(globalThis, "fetch", async () => {
			throw new TypeError("fetch failed");
		});
		assert.equal(await accessEmail(req(await sign({})), on), null);
	});

	test("a write the browser marks as coming from another site is refused, Origin or not", async (t) => {
		const { sign, on } = await team(t);
		t.after(() => env.DB.prepare("DELETE FROM users").run());
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, games, created_at) VALUES ('u_boss', 'owner@example.test', 'Boss', 'owner', '*', 0)",
		).run();
		const jwt = await sign({});
		const add = (site: string) =>
			handle(
				new Request("https://app.example.test/api/users", {
					method: "POST",
					headers: { "cf-access-jwt-assertion": jwt, "sec-fetch-site": site },
					body: JSON.stringify({ email: `${site}@example.test`, name: site, role: "viewer", games: "*" }),
				}),
				on,
			);
		for (const site of ["cross-site", "same-site"]) assert.equal((await add(site)).status, 403, site);
		assert.equal((await add("same-origin")).status, 201);
	});

	test("getting through Access makes no one a member, not even on a deployment with none: the admin token adds the first", async (t) => {
		const { sign, on, req } = await team(t);
		t.after(() => env.DB.prepare("DELETE FROM users").run());
		const jwt = await sign({});
		assert.equal(await authenticate(req(jwt), on), null);
		assert.equal((await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM users")).n, 0);
		// The sign-in page is told where the admin token adds the first member: the event address, outside Access.
		const check = async (e: Env) =>
			(
				await handle(
					new Request("https://app.example.test/api/sign-in", { headers: { "cf-access-jwt-assertion": jwt } }),
					e,
				)
			).json();
		assert.deepEqual(await check({ ...on, INGEST_URL: "https://in.example.test" }), {
			access: true,
			email: "owner@example.test",
			first: "https://in.example.test/api/users",
		});
		const added = await handle(
			new Request("https://in.example.test/api/users", {
				method: "POST",
				headers: { authorization: `Bearer ${env.ADMIN_TOKEN}` },
				body: JSON.stringify({ email: "owner@example.test", name: "Owner", role: "owner", games: "*" }),
			}),
			on,
		);
		assert.equal(added.status, 201);
		const owner = await authenticate(req(jwt), on);
		assert.equal(owner?.role, "owner");
		assert.equal(owner?.name, "Owner");
		// With a member, the hint is gone, and someone else Access lets through is still no one.
		assert.deepEqual(await check(on), { access: true, email: "owner@example.test" });
		assert.equal(await authenticate(req(await sign({ email: "stranger@example.test" })), on), null);
	});

	test("a member signs in by their email, with their current role, and not while disabled", async (t) => {
		const { sign, on, req } = await team(t);
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, games, created_at) VALUES ('u_owner', 'boss@example.test', 'Boss', 'owner', '*', 0), ('u_ed', 'ed@example.test', 'Ed', 'editor', '[\"A\"]', 0)",
		).run();
		t.after(() => env.DB.prepare("DELETE FROM users").run());
		assert.deepEqual(await authenticate(req(await sign({ email: "ED@example.test" })), on), {
			kind: "user",
			id: "u_ed",
			name: "Ed",
			role: "editor",
			games: ["A"],
			write: true,
		});
		await env.DB.prepare("UPDATE users SET disabled_at = 1 WHERE id = 'u_ed'").run();
		assert.equal(await authenticate(req(await sign({ email: "ed@example.test" })), on), null);
	});

	test("with Access on, sessions from passwords or the admin token are refused, and tokens still work", async (t) => {
		const { on, req } = await team(t);
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, games, created_at) VALUES ('u_pw', 'pw@example.test', 'Pw', 'owner', '*', 0)",
		).run();
		t.after(() => env.DB.prepare("DELETE FROM users").run());
		const member = await userSession(env, "u_pw", 0);
		const admin = await sessionValue(env.ADMIN_TOKEN);
		for (const cookie of [member, admin]) {
			assert.ok(
				await authenticate(req(undefined, { cookie: `__Host-mw_session=${cookie}` }), env),
				"off: the cookie works",
			);
			assert.equal(await authenticate(req(undefined, { cookie: `__Host-mw_session=${cookie}` }), on), null);
		}
		// The admin token as a Bearer header is for scripts and the job runner, as API tokens are.
		assert.equal(
			(await authenticate(req(undefined, { authorization: `Bearer ${env.ADMIN_TOKEN}` }), on))?.kind,
			"admin_token",
		);
	});

	test("the API: no password sign-in, members are added without links, and sign-out goes through Access", async (t) => {
		const { sign, on, domain } = await team(t);
		t.after(() => env.DB.prepare("DELETE FROM users").run());
		const jwt = await sign({});
		const call = (path: string, init: RequestInit = {}, as: string | null = jwt) =>
			handle(
				new Request(`https://app.example.test/api${path}`, {
					...init,
					headers: { ...(as ? { "cf-access-jwt-assertion": as } : {}), "content-type": "application/json" },
				}),
				on,
			);
		const read = async <T>(res: Response | Promise<Response>) => (await (await res).json()) as T;

		// The sign-in check says how to sign in, and as whom.
		assert.deepEqual(await read(call("/sign-in", {}, null)), { access: true, email: null });
		await env.DB.prepare(
			"INSERT INTO users (id, email, name, role, games, created_at) VALUES ('u_boss', 'owner@example.test', 'Boss', 'owner', '*', 0)",
		).run();
		assert.deepEqual(await read(call("/sign-in")), { access: true, email: "owner@example.test" });
		assert.deepEqual(await read(handle(new Request("https://x/api/sign-in"), env)), { access: false, email: null });

		const me = await read<{ access: boolean; role: string }>(call("/me"));
		assert.equal(me.access, true);
		assert.equal(me.role, "owner");

		for (const [path, body] of [
			["/login", { token: env.ADMIN_TOKEN }],
			["/login", { email: "owner@example.test", password: "correct horse battery" }],
			["/invites/0123456789abcdef0123456789abcdef0123456789abcdef", { password: "correct horse battery" }],
		] as const) {
			const res = await call(path, { method: "POST", body: JSON.stringify(body) }, null);
			assert.equal(res.status, 403, path);
			assert.match((await read<{ error: string }>(res)).error, /Cloudflare Access/);
		}

		const added = await call("/users", {
			method: "POST",
			body: JSON.stringify({ email: "new@example.test", name: "New", role: "viewer", games: "*" }),
		});
		assert.equal(added.status, 201);
		const { id, link } = await read<{ id: string; link: string | null }>(added);
		assert.equal(link, null);
		assert.equal((await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM invites")).n, 0);
		const reset = await call(`/users/${id}/reset`, { method: "POST" });
		assert.equal(reset.status, 403);

		const out = await read<{ ok: boolean; logout: string }>(call("/logout", { method: "POST" }));
		assert.deepEqual(out, { ok: true, logout: "/cdn-cgi/access/logout" });
		assert.ok(domain);
	});

	test("share links and agents use the event address, which Access doesn't stand in front of", async (t) => {
		const { sign, on } = await team(t);
		t.after(() => env.DB.prepare("DELETE FROM users").run());
		t.after(() => env.DB.prepare("DELETE FROM dashboards").run());
		const jwt = await sign({});
		await env.DB.prepare(
			"INSERT INTO dashboards (project_id, id, name, layout, position, updated_at) VALUES ('A', 'd_share', 'Shared', '[]', 0, 0)",
		).run();
		const share = (e: Env) =>
			handle(
				new Request("https://app.example.test/api/games/A/shares", {
					method: "POST",
					headers: { "cf-access-jwt-assertion": jwt, authorization: `Bearer ${env.ADMIN_TOKEN}` },
					body: JSON.stringify({ dashboard: "d_share" }),
				}),
				e,
			);
		const made = (await (await share({ ...on, INGEST_URL: "https://in.example.test" })).json()) as { link: string };
		assert.match(made.link, /^https:\/\/in\.example\.test\/#\/s\/mws_/);
		// Without an event address of its own, the link stays on the address it was made on.
		const here = (await (await share(on)).json()) as { link: string };
		assert.match(here.link, /^https:\/\/app\.example\.test\/#\/s\/mws_/);
	});
});
