// Rate limits (src/limit.ts): Cloudflare's binding where there is one, a counter in the isolate where there is
// none (celld), and the caller's address that sign-in tries are counted under.

import assert from "node:assert/strict";
import { test } from "node:test";
import { experimental_readRawConfig } from "wrangler";
import {
	allowed,
	CAP,
	clientAddress,
	EVENTS,
	PER_SOURCE,
	SHARE_REQUESTS,
	SIGN_IN,
	SIGN_IN_ACCOUNT,
} from "../../src/limit.ts";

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

test("without a binding, a flood of new keys can't grow memory or lock anyone out: the oldest count goes", async () => {
	const rule = { limit: 1, period: 60 };
	const t = 9_000_000;
	for (let i = 0; i < CAP; i++) assert.equal(await allowed(undefined, `many-${i}`, rule, t), true);
	// Full: each new key still gets a count of its own, and the oldest counts make room for them.
	assert.equal(await allowed(undefined, "new-1", rule, t + 1), true);
	assert.equal(await allowed(undefined, "new-2", rule, t + 2), true);
	assert.equal(await allowed(undefined, "new-1", rule, t + 3), false, "a new key is counted like any other");
	assert.equal(await allowed(undefined, "many-0", rule, t + 4), true, "the oldest count was dropped");
	assert.equal(await allowed(undefined, "many-5000", rule, t + 5), false, "younger counts stay");
	// Once the period is over every count from it starts over.
	assert.equal(await allowed(undefined, "many-5000", rule, t + 60_000), true);
});

test("each limit keeps its own counts, so a flood on one can't push another's counts out", async () => {
	const signIn = { limit: 1, period: 60 };
	const events = { limit: 1, period: 60 };
	const t = 20_000_000;
	assert.equal(await allowed(undefined, "pk_game", events, t), true);
	for (let i = 0; i <= CAP; i++) await allowed(undefined, `flood-${i}`, signIn, t);
	assert.equal(await allowed(undefined, "pk_game", events, t + 1), false, "the game key is still counted");
});

test("the fallback limits match the ones wrangler.jsonc gives Cloudflare", () => {
	const { rawConfig } = experimental_readRawConfig({ config: "wrangler.jsonc" });
	const simple = (name: string) => rawConfig.ratelimits?.find((r) => r.name === name)?.simple;
	assert.deepEqual(simple("LIMITER"), EVENTS);
	assert.deepEqual(simple("LOGIN_LIMITER"), SIGN_IN);
	assert.deepEqual(simple("LOGIN_ACCOUNT_LIMITER"), SIGN_IN_ACCOUNT);
	assert.deepEqual(simple("SHARE_LIMITER"), SHARE_REQUESTS);
	assert.deepEqual(simple("SOURCE_LIMITER"), PER_SOURCE);
	// The hosted environment declares its own (bindings aren't inherited), with the same limits.
	const hosted = (name: string) => rawConfig.env?.hosted?.ratelimits?.find((r) => r.name === name)?.simple;
	assert.deepEqual(hosted("SHARE_LIMITER"), SHARE_REQUESTS);
	assert.deepEqual(hosted("SOURCE_LIMITER"), PER_SOURCE);
	assert.deepEqual(hosted("LOGIN_ACCOUNT_LIMITER"), SIGN_IN_ACCOUNT);
});

test("a game's key limit is a backstop many senders reach together, not a few at their own share", () => {
	assert.equal(EVENTS.period, PER_SOURCE.period);
	assert.ok(
		EVENTS.limit >= 20 * PER_SOURCE.limit,
		`${EVENTS.limit} is ${EVENTS.limit / PER_SOURCE.limit} senders' shares`,
	);
});

test("for the per-sender event limit an IPv6 caller is counted by its /56, which one home or host is often given", () => {
	const from = (address: string) =>
		clientAddress(new Request("http://x/", { headers: { "x-forwarded-for": address } }), false, 56);
	assert.equal(from("2001:db8:abcd:1200::1"), "2001:db8:abcd:1200::/56");
	assert.equal(from("2001:db8:abcd:12ff:9::9"), "2001:db8:abcd:1200::/56", "another /64 of the same /56");
	assert.equal(from("2001:db8:abcd:1300::1"), "2001:db8:abcd:1300::/56");
	assert.equal(from("198.51.100.4"), "198.51.100.4");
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

test("an IPv6 caller is counted by its /64, so one host can't take fresh tries from its spare addresses", () => {
	const from = (address: string) =>
		clientAddress(new Request("http://x/", { headers: { "x-forwarded-for": address } }), false);
	const net = "2001:db8:abcd:12::/64";
	assert.equal(from("2001:db8:abcd:12:1::5"), net);
	assert.equal(from("2001:db8:abcd:12:ffff:ffff:ffff:1"), net);
	assert.equal(from("2001:0DB8:ABCD:0012::1"), net, "written differently, same network");
	assert.equal(from("2001:db8:abcd:13::1"), "2001:db8:abcd:13::/64");
	assert.equal(from("2001:db8::1"), "2001:db8:0:0::/64");
	assert.equal(from("::1"), "0:0:0:0::/64");
	assert.equal(from("fe80::1%eth0"), "fe80:0:0:0::/64", "the interface name is not part of it");
	// An IPv4 address, plain or written as IPv6, is counted as itself.
	assert.equal(from("::ffff:198.51.100.4"), "198.51.100.4");
	assert.equal(from("198.51.100.4"), "198.51.100.4");
	// Anything a client makes up still gives a key, never an error.
	assert.equal(typeof from("1:2:3:4:5:6:7::8:9"), "string");
	assert.equal(typeof from("::::"), "string");
	// On Cloudflare too: its binding counts per key, and the key is the network.
	const cf = new Request("http://x/", { headers: { "cf-connecting-ip": "2001:db8:abcd:12:9::9" } });
	assert.equal(clientAddress(cf, true), net);
});
