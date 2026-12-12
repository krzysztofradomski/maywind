// The headers every Worker reply carries (src/index.ts): HTTPS is pinned, MIME sniffing is refused, and the admin
// API and MCP replies stay private to the admin's own origin.
import assert from "node:assert/strict";
import { test } from "node:test";
import { env, handle, useWorker } from "../worker.ts";

useWorker({ seed: true });

const HSTS = "max-age=31536000";
const at = (url: string, init?: RequestInit) => handle(new Request(url, init), env);
const rpc = (authorization?: string) =>
	at("https://app.example.test/mcp", {
		method: "POST",
		headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
	});

test("every Worker reply pins HTTPS and refuses MIME sniffing", async () => {
	const replies: [string, Response][] = [
		["/api/games", await at("https://app.example.test/api/games")],
		["/api/openapi.json", await at("https://app.example.test/api/openapi.json")],
		["/mcp signed out", await rpc()],
		["/mcp", await rpc("Bearer s3cret")],
		["/v1/c", await at("https://in.example.test/v1/c?k=pk_a&i=install-0001")],
		["/status.json", await at("https://app.example.test/status.json")],
	];
	for (const [what, res] of replies) {
		assert.equal(res.headers.get("strict-transport-security"), HSTS, what);
		assert.equal(res.headers.get("x-content-type-options"), "nosniff", what);
	}
	// Behind celld's TLS proxy the Worker sees http: the browser still talks HTTPS to the proxy, so HSTS is sent.
	const proxied = await at("http://app.example.test/api/games");
	assert.equal(proxied.headers.get("strict-transport-security"), HSTS);
});

test("admin API and MCP replies are never stored and never readable by another origin", async () => {
	const replies: [string, Response][] = [
		["/api/games signed out", await at("https://app.example.test/api/games")],
		["/api/games", await at("https://app.example.test/api/games", { headers: { authorization: "Bearer s3cret" } })],
		["/mcp signed out", await rpc()],
		["/mcp", await rpc("Bearer s3cret")],
	];
	for (const [what, res] of replies) {
		assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin", what);
		assert.equal(res.headers.get("cache-control"), "no-store", what);
	}
	// The API description names this host, so only the browser that asked may keep it.
	const description = await at("https://app.example.test/api/openapi.json");
	assert.equal(description.headers.get("cache-control"), "private, max-age=300");
	assert.equal(description.headers.get("cross-origin-resource-policy"), "same-origin");
});

test("game endpoints stay open to every origin", async () => {
	const config = await at("https://in.example.test/v1/c?k=pk_a&i=install-0001");
	assert.equal(config.status, 200);
	assert.equal(config.headers.get("access-control-allow-origin"), "*");
	assert.equal(config.headers.get("cross-origin-resource-policy"), null);
});

test("a local dev host gets no HSTS, so it never pins localhost to HTTPS", async () => {
	for (const host of ["localhost:8787", "127.0.0.1:9876", "[::1]:8787", "maywind.localhost"]) {
		const res = await at(`http://${host}/api/games`);
		assert.equal(res.headers.get("strict-transport-security"), null, host);
		assert.equal(res.headers.get("x-content-type-options"), "nosniff", host);
	}
});
