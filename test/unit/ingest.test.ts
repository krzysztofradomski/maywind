// The public endpoints games talk to (src/ingest.ts): POST /v1/e and GET /v1/c.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	LEGACY_BODY_BYTES,
	MAX_BODY_BYTES,
	MAX_EVENTS,
	MAX_FIELD_TEXT,
	MAX_FIELDS,
	MAX_MESSAGE,
} from "../../sdk/wire.ts";
import { configAsk, limitedNoted, shouldNoteLimited } from "../../src/ingest.ts";
import {
	api,
	batch,
	type Created,
	count,
	countingStatements,
	env,
	handle,
	now,
	oneRow,
	post,
	send,
	today,
	useWorker,
} from "../worker.ts";

useWorker({ seed: false });

test("the event endpoint answers CORS preflight and rejects other routes and methods", async () => {
	const pre = await send("/v1/e", { method: "OPTIONS" });
	assert.equal(pre.status, 204);
	assert.equal(pre.headers.get("access-control-allow-origin"), "*");
	assert.equal((await send("/v1/e")).status, 405);
	assert.equal((await send("/v1/collect", { method: "POST" })).status, 404);
});

test("the event endpoint rejects invalid json and oversized bodies without writing", async () => {
	const before = await count("A");
	assert.equal((await post("{nope")).status, 400);
	assert.equal((await post(batch({}, { type: "nope" }))).status, 400);
	const huge = JSON.stringify(batch({ pad: "x".repeat(MAX_BODY_BYTES) }));
	assert.equal((await post(huge)).status, 413);
	// a streamed body with no content-length is capped too
	const stream = new ReadableStream({
		start(c) {
			c.enqueue(new TextEncoder().encode(huge));
			c.close();
		},
	});
	assert.equal((await send("/v1/e", { method: "POST", body: stream, duplex: "half" } as RequestInit)).status, 413);
	assert.equal(await count("A"), before);
});

test("a character split between two chunks of a streamed body arrives whole", async () => {
	const bytes = new TextEncoder().encode(
		JSON.stringify(batch({ install: "install-split" }, { type: "error", status: "error", name: "Kite 🪁 lost" })),
	);
	const middle = bytes.indexOf(0xf0) + 2; // inside the kite's four bytes
	const body = new ReadableStream({
		start(c) {
			c.enqueue(bytes.slice(0, middle));
			c.enqueue(bytes.slice(middle));
			c.close();
		},
	});
	assert.equal((await send("/v1/e", { method: "POST", body, duplex: "half" } as RequestInit)).status, 204);
	const row = await oneRow("SELECT name FROM events WHERE install_id = 'install-split'");
	assert.equal(row.name, "Kite 🪁 lost");
});

test("a known key writes rows, the install and its A/B assignment under its project", async () => {
	const before = await count("A");
	assert.equal((await post(batch({ ab: { speed_test: "fast" } }))).status, 204);
	assert.equal(await count("A"), before + 1);
	assert.equal(await count("B"), 0);
	const inst = await oneRow("SELECT * FROM install_log WHERE install_id = 'install-0001'");
	assert.deepEqual([inst.project_id, inst.first_day, inst.platform, inst.runtime], ["A", today, "windows", "browser"]);
	const asg = await oneRow("SELECT project_id, variant FROM assignments WHERE experiment = 'speed_test'");
	assert.deepEqual(asg, { project_id: "A", variant: "fast" });
	// the first variant reported wins
	await post(batch({ ab: { speed_test: "slow" } }));
	assert.equal((await oneRow("SELECT variant FROM assignments WHERE experiment = 'speed_test'")).variant, "fast");
});

test("an older offline event moves the install's first day back", async () => {
	await post(batch({ install: "install-late", session: "session-late" }, {}));
	await post(batch({ install: "install-late", session: "session-old1" }, { ts: now - 3 * 86400000 }));
	const row = await oneRow("SELECT first_day FROM install_log WHERE install_id = 'install-late'");
	assert.equal(row.first_day, new Date(now - 3 * 86400000).toISOString().slice(0, 10));
});

test("an unknown key is rejected and writes nothing", async () => {
	const total = (await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM events")).n;
	assert.equal((await post(batch({ key: "pk_missing" }))).status, 403);
	assert.equal((await send("/v1/c?k=pk_missing")).status, 403);
	assert.equal((await oneRow("SELECT COUNT(*) AS n FROM events")).n, total);
});

test("a KV entry that isn't a game key (a live config, the status probe) is never taken for one", async () => {
	const total = (await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM events")).n;
	for (const key of ["status:probe", "cfg:probe"]) {
		await env.KEYS.put(key, "A");
		assert.equal((await post(batch({ key }))).status, 403, key);
		assert.equal((await send(`/v1/c?k=${key}`)).status, 403, key);
		await env.KEYS.delete(key);
	}
	assert.equal((await oneRow("SELECT COUNT(*) AS n FROM events")).n, total);
});

test("the project comes from the key, not the payload", async () => {
	assert.equal(
		(
			await post(
				batch(
					{ key: "pk_b", project_id: "A", install: "install-000b" },
					{ type: "error", status: undefined, name: "only-in-B" },
				),
			)
		).status,
		204,
	);
	const row = await oneRow("SELECT project_id FROM events WHERE name = 'only-in-B'");
	assert.equal(row.project_id, "B");
});

test("off Cloudflare, country comes from the proxy's x-client-country header; Cloudflare's own lookup wins", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Proxied" } })).body;
	const req = (install: string, header: string, cf?: { country: string }) =>
		Object.assign(
			new Request("http://x/v1/e", {
				method: "POST",
				body: JSON.stringify(batch({ key, install })),
				headers: { "x-client-country": header },
			}),
			cf ? { cf } : {},
		);
	for (const r of [req("install-px01", "PL"), req("install-px02", "pl"), req("install-px03", "PL", { country: "DE" })])
		assert.equal((await handle(r, env)).status, 204);
	const { results } = await env.DB.prepare(
		"SELECT install_id, country FROM install_log WHERE project_id = ? ORDER BY install_id",
	)
		.bind(id)
		.all<{ install_id: string; country: string | null }>();
	assert.deepEqual(
		results.map((r) => [r.install_id, r.country]),
		[
			["install-px01", "PL"],
			["install-px02", null],
			["install-px03", "DE"],
		],
	);
});

test("only real game keys are counted by the rate limit: a made-up key is refused before it is counted", async () => {
	const counted: string[] = [];
	const watched = {
		...env,
		LIMITER: {
			limit: async ({ key }: { key: string }) => {
				counted.push(key);
				return { success: true };
			},
		},
	};
	const req = (b: unknown) => new Request("http://x/v1/e", { method: "POST", body: JSON.stringify(b) });
	assert.equal((await handle(req(batch({ key: "pk_made_up" })), watched)).status, 403);
	assert.equal((await handle(new Request("http://x/v1/c?k=pk_made_up"), watched)).status, 403);
	assert.equal(
		(await handle(new Request("http://x/v1/e?k=pk_made_up", { method: "POST", body: "{}" }), watched)).status,
		403,
	);
	assert.deepEqual(counted, []);
	assert.equal((await handle(req(batch()), watched)).status, 204);
	assert.equal((await handle(new Request("http://x/v1/c?k=pk_a"), watched)).status, 200);
	assert.deepEqual(counted, ["pk_a", "pk_a"]);
});

test("one address can't use up a game's shared limit: it has a limit of its own, counted first", async () => {
	// The key is public (it ships in every build), so the per-key limit alone lets one sender lock every player out.
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Flooded" } })).body;
	const counted: string[] = [];
	const watched = {
		...env,
		SOURCE_LIMITER: {
			limit: async ({ key: k }: { key: string }) => ({ success: !k.endsWith("|203.0.113.9") }),
		},
		LIMITER: {
			limit: async ({ key: k }: { key: string }) => {
				counted.push(k);
				return { success: true };
			},
		},
	};
	const from = (address: string, path = "/v1/e", body?: unknown) =>
		new Request(`http://x${path}`, {
			method: body === undefined ? "GET" : "POST",
			body: body === undefined ? undefined : JSON.stringify(body),
			headers: { "cf-connecting-ip": address },
		});
	assert.equal((await handle(from("203.0.113.9", "/v1/e", batch({ key })), watched)).status, 429);
	assert.equal((await handle(from("203.0.113.9", `/v1/e?k=${key}`, batch({ key })), watched)).status, 429);
	assert.equal((await handle(from("203.0.113.9", `/v1/c?k=${key}`), watched)).status, 429);
	assert.deepEqual(counted, [], "the flood isn't charged to the game's shared limit");
	assert.equal(await count(id), 0);
	assert.equal((await handle(from("198.51.100.7", "/v1/e", batch({ key })), watched)).status, 204);
	assert.deepEqual(counted, [key]);
});

test("two /64s of one IPv6 /56 are one sender to the per-sender limit", async () => {
	const { key } = (await api<Created>("/games", { method: "POST", body: { name: "Prefixes" } })).body;
	const sources: string[] = [];
	const watched = {
		...env,
		SOURCE_LIMITER: {
			limit: async ({ key: k }: { key: string }) => {
				sources.push(k);
				return { success: true };
			},
		},
	};
	for (const address of ["2001:db8:abcd:1200::1", "2001:db8:abcd:12ff::1"])
		await handle(new Request(`http://x/v1/c?k=${key}`, { headers: { "cf-connecting-ip": address } }), watched);
	assert.deepEqual(sources, [`${key}|2001:db8:abcd:1200::/56`, `${key}|2001:db8:abcd:1200::/56`]);
});

test("a rate-limited key gets 429 and writes nothing; country is kept only when it is a real code", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Edges" } })).body;
	const limited = { ...env, LIMITER: { limit: async () => ({ success: false }) } };
	const req = (b: unknown, cf?: { country?: string }) =>
		Object.assign(new Request("http://x/v1/e", { method: "POST", body: JSON.stringify(b) }), cf ? { cf } : {});
	assert.equal((await handle(req(batch({ key })), limited)).status, 429);
	assert.equal(await count(id), 0);
	for (const [install, country] of [
		["install-de01", "DE"],
		["install-tor1", "T1"],
		["install-xx01", "XX"],
		["install-low1", "de"],
		["install-none", undefined],
	] as [string, string | undefined][]) {
		assert.equal((await handle(req(batch({ key, install }), { country }), env)).status, 204);
	}
	const { results } = await env.DB.prepare(
		"SELECT install_id, country FROM install_log WHERE project_id = ? ORDER BY install_id",
	)
		.bind(id)
		.all<{ install_id: string; country: string | null }>();
	assert.deepEqual(
		results.map((r) => [r.install_id, r.country]),
		[
			["install-de01", "DE"],
			["install-low1", null],
			["install-none", null],
			["install-tor1", null],
			["install-xx01", null],
		],
	);
});

test("with DEMO_READ_ONLY set, the demo game takes no events from outside; other games and its config are untouched", async () => {
	await env.DB.prepare(
		"INSERT INTO projects (id, name, created_at, public_key) VALUES ('demo', 'Paper Kites (demo)', 0, 'pk_demo')",
	).run();
	await env.KEYS.put("pk_demo", "demo");
	const event = (key: string) =>
		new Request("http://x/v1/e", { method: "POST", body: JSON.stringify(batch({ key, install: "install-demo1" })) });
	const locked: Env = { ...env, DEMO_READ_ONLY: "true" };

	const refused = await handle(event("pk_demo"), locked);
	assert.equal(refused.status, 403);
	assert.deepEqual(await refused.json(), { error: "the demo game is read only" });
	assert.equal(await count("demo"), 0);
	assert.equal((await handle(event("pk_a"), locked)).status, 204, "other games still take events");
	assert.equal(
		(await handle(new Request("http://x/v1/c?k=pk_demo"), locked)).status,
		200,
		"its config is still served",
	);

	assert.equal(
		(await handle(event("pk_demo"), env)).status,
		204,
		"without the setting it takes events, as the example page needs",
	);
	assert.equal(await count("demo"), 1);
});

test("field text is stripped of control characters and cut to 100", async () => {
	assert.equal(
		(await post(batch({}, { type: "design", name: "pick", fields: { hero: `ma\u0000ge${"x".repeat(200)}` } }))).status,
		204,
	);
	const row = await oneRow<{ fields: string }>("SELECT fields FROM events WHERE project_id = 'A' AND name = 'pick'");
	assert.equal((JSON.parse(row.fields) as { hero: string }).hero, `ma ge${"x".repeat(200)}`.slice(0, 100));
});

test("a batch without the new fields is stored as before", async () => {
	const before = await count("A");
	assert.equal((await post(batch({}, { name: "legacy-fields" }))).status, 204);
	assert.equal(await count("A"), before + 1);
	assert.equal(
		(
			await oneRow<{ fields: string | null }>(
				"SELECT fields FROM events WHERE project_id = 'A' AND name = 'legacy-fields'",
			)
		).fields,
		null,
	);
	assert.equal((await post(batch({}, { name: "empty-fields", fields: {} }))).status, 204);
	assert.equal(
		(
			await oneRow<{ fields: string | null }>(
				"SELECT fields FROM events WHERE project_id = 'A' AND name = 'empty-fields'",
			)
		).fields,
		null,
	);
});

test("invalid event fields reject the batch without writing", async () => {
	const before = await count("A");
	for (const [fields, error] of [
		[Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, i])), "too many fields"],
		[{ "bad key": 1 }, "bad field name"],
		[{ k: { nested: 1 } }, "bad field value"],
	] as [Record<string, unknown>, string][]) {
		const reply = await post(batch({}, { fields }));
		assert.equal(reply.status, 400);
		assert.deepEqual(await reply.json(), { error });
	}
	assert.equal(await count("A"), before);
});

test("a 100-event batch with 16 full fields per event is accepted with ?k=", async () => {
	const fields = Object.fromEntries(
		Array.from({ length: MAX_FIELDS }, (_, i) => [String(i).padStart(64, "k"), "界".repeat(MAX_FIELD_TEXT)]),
	);
	const before = await count("A");
	const events = Array.from({ length: MAX_EVENTS }, () => ({
		type: "error",
		name: "界".repeat(MAX_MESSAGE),
		status: "critical",
		fields,
		ts: now,
	}));
	const body = JSON.stringify(batch({ events }));
	assert.equal((await send("/v1/e?k=pk_a", { method: "POST", body })).status, 204);
	assert.equal(await count("A"), before + 100);
	assert.equal((await post(body)).status, 413, "over the cap of builds from before ?k=");
});

test("errors store cleaned detail and a server fingerprint, other events store neither", async () => {
	const { fingerprint } = await import("../../src/fingerprint.ts");
	const detail = "Error: boom\r\nat spawn (game.js:10:3)\u0000";
	assert.equal(
		(await post(batch({}, { type: "error", name: "detail-error", status: undefined, detail, fp: "forged" }))).status,
		204,
	);
	const row = await oneRow<{ detail: string; fp: string }>(
		"SELECT detail, fp FROM events WHERE project_id = 'A' AND name = 'detail-error'",
	);
	assert.equal(row.detail, "Error: boom\nat spawn (game.js:10:3) ");
	assert.equal(row.fp, await fingerprint("detail-error", row.detail));
	assert.equal((await post(batch({}, { type: "error", name: "no-detail-error", status: undefined }))).status, 204);
	assert.equal(
		(await oneRow<{ fp: string }>("SELECT fp FROM events WHERE project_id = 'A' AND name = 'no-detail-error'")).fp,
		await fingerprint("no-detail-error", null),
	);
	assert.equal((await post(batch({}, { type: "design", name: "no-detail-design", fp: "forged" }))).status, 204);
	assert.deepEqual(await oneRow("SELECT detail, fp FROM events WHERE project_id = 'A' AND name = 'no-detail-design'"), {
		detail: null,
		fp: null,
	});
});

test("posting the same batch twice stores its events once, and the install and assignments are unchanged", async () => {
	const before = await count("A");
	const b = batch({ install: "install-retry", session: "session-retry", ab: { retry_test: "fast" } }, { n: 1 });
	assert.equal((await post(b)).status, 204);
	const install = await oneRow("SELECT * FROM install_log WHERE install_id = 'install-retry'");
	const assignment = await oneRow("SELECT * FROM assignments WHERE install_id = 'install-retry'");
	assert.equal((await post(b)).status, 204);
	assert.equal(await count("A"), before + 1);
	assert.deepEqual(await oneRow("SELECT * FROM install_log WHERE install_id = 'install-retry'"), install);
	assert.deepEqual(await oneRow("SELECT * FROM assignments WHERE install_id = 'install-retry'"), assignment);
	assert.equal((await oneRow<{ n: number }>("SELECT n FROM events WHERE install_id = 'install-retry'")).n, 1);
});

test("a batch with a repeated event and a new one stores only the new one; another install may reuse a number", async () => {
	const before = await count("A");
	const at = { install: "install-part", session: "session-part" };
	await post(batch(at, { n: 1 }));
	await post({ ...batch(at), events: [...batch(at, { n: 1 }).events, ...batch(at, { n: 2 }).events] });
	assert.equal(await count("A"), before + 2);
	await post(batch({ install: "install-other", session: "session-other" }, { n: 1 }));
	assert.equal(await count("A"), before + 3);
});

test("the same install and n in another session is a new event", async () => {
	const before = await count("A");
	await post(batch({ install: "install-two", session: "session-one" }, { n: 0 }));
	await post(batch({ install: "install-two", session: "session-two" }, { n: 0 }));
	assert.equal(await count("A"), before + 2);
});

test("events without n are never deduplicated", async () => {
	const before = await count("A");
	const b = batch({ install: "install-old", session: "session-old" });
	await post(b);
	await post(b);
	assert.equal(await count("A"), before + 2);
});

test("n must be a non-negative safe integer", async () => {
	for (const n of [-1, 1.5, "1", null, Number.MAX_SAFE_INTEGER + 1, true])
		assert.equal((await post(batch({}, { n }))).status, 400, `n = ${String(n)}`);
	assert.equal((await post(batch({ install: "install-n-zero" }, { n: 0 }))).status, 204);
	assert.equal((await post(batch({ install: "install-n-max" }, { n: Number.MAX_SAFE_INTEGER }))).status, 204);
});

// --- config requests say who is asking

test("configAsk ignores a bad platform", () => {
	const ask = (q: string) => configAsk(new URL(`http://x/v1/c?${q}`), new Request("http://x/v1/c"));
	assert.deepEqual(ask("k=pk_a&i=install-abc1&p=ios&r=app&v=1.2.3"), {
		install: "install-abc1",
		platform: "ios",
		runtime: "app",
		version: "1.2.3",
		country: null,
	});
	assert.deepEqual(ask("k=pk_a&i=x&p=amiga&r=cloud&v=bad%20version"), {
		install: null,
		platform: null,
		runtime: null,
		version: null,
		country: null,
	});
	assert.deepEqual(ask("k=pk_a"), { install: null, platform: null, runtime: null, version: null, country: null });
	const withCountry = configAsk(
		new URL("http://x/v1/c?k=pk_a"),
		new Request("http://x/v1/c", { headers: { "x-client-country": "PL" } }),
	);
	assert.equal(withCountry.country, "PL");
});

test("old /v1/c?k= requests get the same answer as before", async () => {
	const old = await send("/v1/c?k=pk_a");
	const asked = await send("/v1/c?k=pk_a&i=install-abc1&p=amiga&r=app&v=1.0.0");
	assert.equal(old.status, 200);
	assert.equal(asked.status, 200);
	assert.equal(await asked.text(), await old.text());
	for (const h of ["cache-control", "access-control-allow-origin"]) {
		assert.equal(asked.headers.get(h), old.headers.get(h), h);
	}
	assert.equal((await send("/v1/c")).status, 400);
	assert.equal((await send("/v1/c?k=pk_nope&p=ios")).status, 403);
});

test("GET /v1/c with i,p resolves and is private; with k only it is public and untargeted", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Targeted" } })).body;
	const rules = [
		{
			id: "ios_speed",
			audience: { match: "all", conditions: [{ attr: "platform", op: "is", values: ["ios"] }] },
			rollout: 100,
			values: { speed: 2 },
		},
	];
	assert.equal(
		(await api(`/games/${id}/config`, { method: "PUT", body: { values: { speed: 1, title: "Hi" }, rules } })).status,
		200,
	);
	// An experiment for iOS only, as Task 3 will save it; written here straight into the live document.
	const variants = [
		{ name: "a", weight: 1, values: {} },
		{ name: "b", weight: 1, values: {} },
	];
	const live = JSON.parse((await env.KEYS.get(`cfg:${id}`)) ?? "") as Record<string, unknown>;
	await env.KEYS.put(
		`cfg:${id}`,
		JSON.stringify({ ...live, experiments: [{ id: "ios_test", variants, audience: rules[0].audience, traffic: 100 }] }),
	);
	type Answer = { v: number; values: Record<string, unknown>; experiments: { id: string }[] };
	const get = async (q: string) => {
		const res = await send(`/v1/c?k=${key}${q}`);
		return { cache: res.headers.get("cache-control"), body: await res.json<Answer>() };
	};

	const ios = await get("&i=install-ios1&p=ios&r=app&v=1.0.0");
	assert.equal(ios.cache, "private, max-age=60");
	assert.deepEqual(ios.body, {
		v: 1,
		values: { speed: 2, title: "Hi" },
		experiments: [{ id: "ios_test", variants }],
	});
	const android = await get("&i=install-and1&p=android");
	assert.equal(android.cache, "private, max-age=60");
	assert.deepEqual(android.body, { v: 1, values: { speed: 1, title: "Hi" }, experiments: [] });
	// An old SDK on iOS: the base values and no targeted experiment, cacheable by anyone.
	for (const old of ["", "&p=ios", "&i=x&p=ios"]) {
		const res = await get(old);
		assert.equal(res.cache, "public, max-age=60", old);
		assert.deepEqual(res.body, { v: 1, values: { speed: 1, title: "Hi" }, experiments: [] }, old);
	}
	assert.equal((await env.KEYS.get(`cfg:${id}`))?.includes("ios_speed"), true, "the rules stay in the live document");
});

test("no segment rules means no D1 read on /v1/c", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Segment reads" } })).body;
	const ios = { match: "all", conditions: [{ attr: "platform", op: "is", values: ["ios"] }] };
	const payers = { match: "all", conditions: [{ segment: "payers" }] };
	const publish = async (audience: unknown) =>
		assert.equal(
			(
				await api(`/games/${id}/config`, {
					method: "PUT",
					body: { values: { price: 2 }, rules: [{ id: "r", audience, rollout: 100, values: { price: 1 } }] },
				})
			).status,
			200,
		);
	// The statements one GET /v1/c prepares on D1.
	const reads = async (q: string) => {
		const watched = countingStatements();
		const res = await handle(new Request(`http://x/v1/c?k=${key}${q}`), watched.env);
		assert.equal(res.status, 200);
		return watched.sql;
	};

	await publish(ios);
	assert.deepEqual(await reads("&i=install-seg1&p=ios"), [], "rules without a segment read no membership");
	await publish(payers);
	assert.deepEqual(await reads(""), [], "an old SDK isn't targeted, so its membership isn't read");
	assert.deepEqual(await reads("&i=bad%20id&p=ios"), [], "nor is an install id the batch rules refuse");
	const one = await reads("&i=install-seg1&p=ios");
	assert.equal(one.length, 1, "a segment rule and an install id: one read");
	assert.match(one[0], /SELECT segment FROM mem WHERE install_id = \?2$/);
});

test("a failed membership read gives the base values, not an error", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Membership down" } })).body;
	const payers = { match: "all", conditions: [{ segment: "payers" }] };
	await api(`/games/${id}/config`, {
		method: "PUT",
		body: { values: { price: 2 }, rules: [{ id: "r", audience: payers, rollout: 100, values: { price: 1 } }] },
	});
	// D1 refuses the membership read; the project key lookup goes to KV.
	const DB = new Proxy(env.DB, {
		get(target, prop) {
			if (prop === "prepare")
				return (text: string) => {
					if (/\bmem\b/.test(text)) throw new Error("D1 is unavailable");
					return target.prepare(text);
				};
			const value: unknown = Reflect.get(target, prop);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	const res = await handle(new Request(`http://x/v1/c?k=${key}&i=install-down&p=ios`), { ...env, DB });
	assert.equal(res.status, 200);
	assert.equal(((await res.json()) as { values: { price: number } }).values.price, 2, "as if in no segment");
});

test("a live document written before rules existed is served as it was, to every install, publicly", async () => {
	const { id, key } = (await api<Created>("/games", { method: "POST", body: { name: "Old document" } })).body;
	const variants = [
		{ name: "a", weight: 1, values: { x: 1 } },
		{ name: "b", weight: 1, values: { x: 2 } },
	];
	const old = { v: 7, values: { speed: 3 }, experiments: [{ id: "e", variants }] };
	await env.KEYS.put(`cfg:${id}`, JSON.stringify(old));
	for (const q of ["", "&i=install-old1&p=ios&r=app&v=1.0.0"]) {
		const res = await send(`/v1/c?k=${key}${q}`);
		assert.equal(res.headers.get("cache-control"), "public, max-age=60", q);
		assert.deepEqual(await res.json(), old, q);
	}
});

// --- the key in the event URL (R2-10)

const padded = (bytes: number) => JSON.stringify(batch({ pad: "x".repeat(bytes) }));

const unread = () =>
	new ReadableStream({
		pull() {
			throw new Error("the body was read");
		},
	});
const unreadPost = (k: string) =>
	new Request(`http://x/v1/e?k=${k}`, { method: "POST", body: unread(), duplex: "half" } as RequestInit);

test("with ?k= an empty or over-long key is a 400, without reading the body", async () => {
	assert.equal((await handle(unreadPost(""), env)).status, 400);
	assert.equal((await handle(unreadPost("k".repeat(65)), env)).status, 400);
});

test("with ?k= an unknown key is refused before the body is read, and a limited key too", async () => {
	const req = unreadPost;
	assert.equal((await handle(req("pk_made_up"), env)).status, 403);
	const limited = { ...env, LIMITER: { limit: async () => ({ success: false }) } };
	assert.equal((await handle(req("pk_a"), limited)).status, 429);
});

test("with ?k= the body may be up to 4 MiB; without it the cap is 64 KiB, as before ?k= existed", async () => {
	assert.equal(LEGACY_BODY_BYTES, 65_536);
	const before = await count("A");
	const big = padded(2 * 1024 * 1024);
	assert.equal((await send("/v1/e?k=pk_a", { method: "POST", body: big })).status, 204);
	assert.equal(await count("A"), before + 1);
	assert.equal((await send("/v1/e", { method: "POST", body: big })).status, 413);
	assert.equal((await send("/v1/e", { method: "POST", body: padded(LEGACY_BODY_BYTES) })).status, 413);
	const legacy = padded(LEGACY_BODY_BYTES - 1000);
	assert.equal((await send("/v1/e", { method: "POST", body: legacy })).status, 204);
	assert.equal((await send("/v1/e?k=pk_a", { method: "POST", body: padded(LEGACY_BODY_BYTES) })).status, 204);
	assert.equal((await send("/v1/e?k=pk_a", { method: "POST", body: padded(MAX_BODY_BYTES) })).status, 413);
});

test("a body whose key differs from ?k= is refused", async () => {
	const before = await count("A");
	const res = await send("/v1/e?k=pk_a", { method: "POST", body: JSON.stringify(batch({ key: "pk_other" })) });
	assert.equal(res.status, 400);
	assert.deepEqual(await res.json(), { error: "key mismatch" });
	assert.equal(await count("A"), before);
});

// --- integration health (ingest_health)

// Health counts per day and reason, and the tests above write some: each of these starts from none.
const fresh = () => env.DB.prepare("DELETE FROM ingest_health").run();
const health = (reason: string) =>
	env.DB.prepare("SELECT n, sample FROM ingest_health WHERE project_id = 'A' AND reason = ?")
		.bind(reason)
		.first<{ n: number; sample: string | null }>();

test("a refused batch with a known key is counted with its reason and a sample", async () => {
	await fresh();
	await post(batch({}, { type: "design", name: "bad name" }));
	await post(batch({}, { type: "design", name: "bad name" }));
	const r = await oneRow<{ n: number; sample: string }>(
		"SELECT n, sample FROM ingest_health WHERE project_id = 'A' AND reason = 'bad name'",
	);
	assert.equal(r.n, 2);
	assert.match(r.sample, /bad name/);
	assert.equal(JSON.parse(r.sample).type, "design", "the sample is the offending event, as JSON text");
});

test("an old time and one too far ahead have their own reasons; a bad batch header counts without a sample", async () => {
	await fresh();
	await post(batch({}, { ts: now - 40 * 86400000 }));
	await post(batch({}, { ts: now + 3 * 3600000 }));
	await post(batch({ install: "x" }));
	assert.equal((await health("old timestamp"))?.n, 1);
	assert.equal((await health("too far in the future"))?.n, 1);
	assert.deepEqual(await health("bad install"), { n: 1, sample: null });
});

test("a key that mismatches the URL's counts as a mismatch without naming the body's key", async () => {
	await fresh();
	const res = await send("/v1/e?k=pk_a", { method: "POST", body: JSON.stringify(batch({ key: "pk_b" })) });
	assert.equal(res.status, 400);
	assert.deepEqual(await health("key mismatch"), { n: 1, sample: null });
	assert.equal((await oneRow("SELECT COUNT(*) AS n FROM ingest_health WHERE project_id = 'B'")).n, 0);
});

test("an unknown key records nothing, and neither does an unparseable body", async () => {
	await fresh();
	const total = async () => (await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM ingest_health")).n;
	const before = await total();
	await post(batch({ key: "pk_missing" }, { type: "design", name: "bad name" }));
	await send("/v1/e?k=pk_missing", { method: "POST", body: JSON.stringify(batch({}, { name: "bad name" })) });
	await post("{nope");
	await post(batch({ key: 5 }));
	assert.equal(await total(), before);
});

test("a sample is cut to 500 characters and the first of the day is kept", async () => {
	await fresh();
	await post(batch({}, { type: "design", name: "x".repeat(300), detail: "d".repeat(600) }));
	const first = await health("bad name");
	assert.ok(first && (first.sample?.length ?? 0) === 500, "cut to 500");
	await post(batch({}, { type: "design", name: "z".repeat(70) }));
	const again = await health("bad name");
	assert.equal(again?.n, 2);
	assert.equal(again?.sample, first?.sample);
});

test("an accepted batch counts as ok and under its SDK id, and a bad SDK id adds no row", async () => {
	await fresh();
	await post(batch({ sdk: "ts/1.0.0" }));
	await post(batch({ sdk: "ts/1.0.0", session: "session-0002" }));
	await post(batch({ sdk: "ts/9.9.9", session: "session-0003" }));
	await post(batch({ sdk: "not an id", session: "session-0004" }));
	assert.equal((await health("ok"))?.n, 4);
	assert.equal((await health("sdk:ts/1.0.0"))?.n, 2);
	assert.equal((await health("sdk:ts/9.9.9"))?.n, 1);
	assert.equal((await oneRow<{ n: number }>("SELECT COUNT(*) AS n FROM ingest_health WHERE reason LIKE 'sdk:%'")).n, 2);
});

test("an accepted batch's health rows go in the same db.batch as its events", async () => {
	await fresh();
	const sizes: number[] = [];
	const real = env.DB.batch.bind(env.DB);
	const spied = Object.assign(Object.create(env.DB), {
		batch: (statements: D1PreparedStatement[]) => {
			sizes.push(statements.length);
			return real(statements);
		},
	}) as D1Database;
	const res = await handle(
		new Request("http://x/v1/e", { method: "POST", body: JSON.stringify(batch({ sdk: "ts/1.0.0" })) }),
		{ ...env, DB: spied },
	);
	assert.equal(res.status, 204);
	// the event, its install, "ok" and the SDK: one round trip
	assert.deepEqual(sizes, [4]);
});

// The Worker notes "rate limited" once a minute per game, from memory: a test that checks it uses a game of its own.
async function newGame(id: string) {
	await env.DB.prepare("INSERT INTO projects (id, name, created_at, public_key) VALUES (?1, ?1, 0, ?2)")
		.bind(id, `pk_${id}`)
		.run();
	await env.KEYS.put(`pk_${id}`, id);
}
const limitedCount = (id: string) =>
	oneRow<{ n: number | null }>(
		"SELECT SUM(n) AS n FROM ingest_health WHERE project_id = ? AND reason = 'rate limited'",
		id,
	);

test("a rate-limited ?k= request counts as rate limited", async () => {
	await newGame("C");
	const limited = { ...env, LIMITER: { limit: async () => ({ success: false }) } };
	const res = await handle(new Request("http://x/v1/e?k=pk_C", { method: "POST", body: "{}" }), limited);
	assert.equal(res.status, 429);
	assert.deepEqual(await limitedCount("C"), { n: 1 });
});

test("a rate-limited batch without ?k= counts as rate limited too, once a minute", async () => {
	await newGame("L");
	const limited = { ...env, LIMITER: { limit: async () => ({ success: false }) } };
	for (let i = 0; i < 3; i++) {
		const res = await handle(
			new Request("http://x/v1/e", { method: "POST", body: JSON.stringify(batch({ key: "pk_L" })) }),
			limited,
		);
		assert.equal(res.status, 429);
	}
	assert.deepEqual(await limitedCount("L"), { n: 1 });
});

test("a refusal for a game that no longer exists writes nothing", async () => {
	await fresh();
	await env.KEYS.put("pk_gone", "gone");
	await post(batch({ key: "pk_gone" }, { type: "design", name: "bad name" }));
	assert.equal((await oneRow("SELECT COUNT(*) AS n FROM ingest_health WHERE project_id = 'gone'")).n, 0);
});

test("a flood of rate-limited requests counts once a minute, not once per request", async () => {
	await newGame("D");
	const limited = { ...env, LIMITER: { limit: async () => ({ success: false }) } };
	for (let i = 0; i < 50; i++)
		assert.equal(
			(await handle(new Request("http://x/v1/e?k=pk_D", { method: "POST", body: "{}" }), limited)).status,
			429,
		);
	assert.deepEqual(await limitedCount("D"), { n: 1 });
});

test("the rate-limit note is made again after a minute, and its memory stays bounded", () => {
	const t = Date.parse("2026-12-03T12:00:00Z");
	assert.equal(shouldNoteLimited("g1", t), true);
	assert.equal(shouldNoteLimited("g1", t + 59_999), false);
	assert.equal(shouldNoteLimited("g1", t + 60_000), true);
	for (let i = 0; i < 10_050; i++) shouldNoteLimited(`flood-${i}`, t + 120_000);
	assert.ok(limitedNoted() <= 10_000);
});

test("only a well-formed SDK version adds an sdk: row", async () => {
	await fresh();
	const sdks = [
		"ts/1.0.0",
		"ts/1.2.3-beta.1",
		"ts/1.2.3+build5",
		"ts/latest",
		"ts/1",
		"ts/1.0",
		"ts/1.0.0.0",
		"rust/0.1.0",
	];
	for (const [i, sdk] of sdks.entries()) await post(batch({ sdk, session: `session-v${i}` }));
	const rows = await env.DB.prepare("SELECT reason FROM ingest_health WHERE reason LIKE 'sdk:%' ORDER BY reason").all<{
		reason: string;
	}>();
	assert.deepEqual(
		rows.results.map((r) => r.reason),
		["sdk:rust/0.1.0", "sdk:ts/1.0.0", "sdk:ts/1.2.3+build5", "sdk:ts/1.2.3-beta.1"],
	);
	assert.equal((await health("ok"))?.n, 8, "the batches themselves are all accepted");
});

test("a sample is cleaned like an event: no query strings, no home directories, no control characters", async () => {
	await fresh();
	await post(
		batch(
			{},
			{
				type: "error",
				name: "boom at https://x/a?token=SECRET\u0007",
				status: "bogus",
				detail: "at https://x/a?token=SECRET /Users/alice/g.js",
				fields: { note: "line\nbreak" },
			},
		),
	);
	const r = await health("bad status");
	assert.ok(r?.sample);
	assert.doesNotMatch(r.sample, /SECRET|alice|\\u0007/);
	const sample = JSON.parse(r.sample) as { name: string; detail: string; fields?: Record<string, string> };
	assert.match(sample.name, /^boom at https:\/\/x\/a/);
	assert.match(sample.detail, /~\//);
	assert.doesNotMatch(JSON.stringify(sample.fields ?? {}), /\\n/);
});

test("every string in a sample loses query strings, credentials and home folders, not only an error's", async () => {
	await fresh();
	await post(
		batch(
			{},
			{
				type: "design",
				name: "bad name",
				item: "https://user:pw@x.test/a?token=SECRET",
				fields: { path: "C:\\Users\\John Smith\\save.dat", home: "/home/alice", url: "https://x/a#SECRET" },
				extra: ["open /Users/alice", { deep: "/Users/alice/x" }],
			},
		),
	);
	const r = await health("bad item");
	assert.ok(r?.sample);
	assert.doesNotMatch(r.sample, /SECRET|alice|John|user:pw/);
	const sample = JSON.parse(r.sample) as { item: string; fields: Record<string, string>; extra: unknown[] };
	assert.equal(sample.item, "https://x.test/a");
	assert.deepEqual(sample.fields, { path: "~\\save.dat", home: "~", url: "https://x/a" });
	assert.deepEqual(sample.extra, ["open ~", { deep: "~/x" }]);
});

test("a sample's keys are cleaned like its strings: a field named after a home folder keeps no name", async () => {
	await fresh();
	await post(batch({}, { type: "design", name: "x", fields: { "C:\\Users\\John Smith\\save": 1 } }));
	const r = await health("bad field name");
	assert.ok(r?.sample);
	assert.doesNotMatch(r.sample, /John|Smith/);
	assert.deepEqual(JSON.parse(r.sample).fields, { "~\\save": 1 });
});
