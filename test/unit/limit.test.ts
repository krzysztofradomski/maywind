// Rate limits (src/limit.ts): Cloudflare's binding where there is one, a counter in the isolate where there is
// none (celld), and the caller's address that sign-in tries are counted under.

import assert from "node:assert/strict";
import { test } from "node:test";
import { experimental_readRawConfig } from "wrangler";
import { allowed, CAP, clientAddress, EVENTS, SIGN_IN } from "../../src/limit.ts";

test("a rate limit binding decides when there is one", async () => {
	const keys: string[] = [];
	const binding = {
		limit: async ({ key }: { key: string }) => {
			keys.push(key);
			return { success: key === "ok" };
		},
	};
	assert.equal(await allowed(binding, "ok", SIGN_IN), true);
	assert.equal(await allowed(binding, "no", SIGN_IN), false);
	assert.deepEqual(keys, ["ok", "no"]);
});

test("without a binding, each key gets `limit` calls per period, then waits for the next period", async () => {
	const rule = { limit: 3, period: 10 };
	const t = 5_000_000;
	for (let i = 0; i < 3; i++) assert.equal(await allowed(undefined, "fallback-a", rule, t + i), true);
	assert.equal(await allowed(undefined, "fallback-a", rule, t + 9_999), false);
	assert.equal(await allowed(undefined, "fallback-b", rule, t), true, "another key has its own count");
	assert.equal(await allowed(undefined, "fallback-a", rule, t + 10_000), true, "a new period starts over");
});

test("without a binding, a flood of new keys can't grow memory: past the cap, new keys share one count", async () => {
	const rule = { limit: 1, period: 60 };
	const t = 9_000_000;
	for (let i = 0; i < CAP; i++) assert.equal(await allowed(undefined, `many-${i}`, rule, t), true);
	// Full: the next new keys are counted together, so the second one is refused though it is new.
	assert.equal(await allowed(undefined, "new-1", rule, t + 1), true);
	assert.equal(await allowed(undefined, "new-2", rule, t + 2), false);
	assert.equal(await allowed(undefined, "many-0", rule, t + 3), false, "a known key keeps its own count");
	// Each limit has its own counts, so a sign-in flood can't crowd out event counts (or the other way round).
	assert.equal(await allowed(undefined, "new-2", { limit: 1, period: 60 }, t + 4), true);
	// Once the period is over the finished counts go, and new keys get counts of their own again.
	assert.equal(await allowed(undefined, "new-3", rule, t + 60_000), true);
	assert.equal(await allowed(undefined, "new-4", rule, t + 60_001), true);
});

test("the fallback limits match the ones wrangler.jsonc gives Cloudflare", () => {
	const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });
	const simple = (name: string) => rawConfig.ratelimits?.find((r) => r.name === name)?.simple;
	assert.deepEqual(simple("LIMITER"), EVENTS);
	assert.deepEqual(simple("LOGIN_LIMITER"), SIGN_IN);
});

test("the caller's address is Cloudflare's, else the one the nearest proxy added, else one shared key", () => {
	const req = (headers: Record<string, string>) => new Request("http://x/", { headers });
	const both = req({ "cf-connecting-ip": "203.0.113.1", "x-forwarded-for": "198.51.100.2" });
	assert.equal(clientAddress(both, true), "203.0.113.1");
	// Off Cloudflare anyone can send cf-connecting-ip, so a new made-up one per try would dodge the sign-in limit.
	assert.equal(clientAddress(both, false), "198.51.100.2");
	assert.equal(clientAddress(req({ "cf-connecting-ip": "203.0.113.1" }), false), "local");
	// A client can send its own x-forwarded-for; the proxy appends the address it saw, so the last one is trusted.
	assert.equal(clientAddress(req({ "x-forwarded-for": "10.9.9.9, 198.51.100.2" }), false), "198.51.100.2");
	assert.equal(clientAddress(req({ "x-forwarded-for": " 198.51.100.3 " }), false), "198.51.100.3");
	assert.equal(clientAddress(req({}), false), "local");
});
