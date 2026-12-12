import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { openapi } from "../../src/openapi.ts";
import { ROUTES } from "../../src/routes.ts";
import { api, env, handle, useWorker } from "../worker.ts";

type Operation = {
	summary: string;
	operationId: string;
	tags: string[];
	security: Record<string, string[]>[];
	"x-maywind-role": string;
	"x-maywind-audit"?: string;
	parameters: { name: string; in: string; required: boolean; schema: { type: string }; description?: string }[];
	requestBody?: {
		content: { "application/json": { schema: { type: string; properties: Record<string, { description: string }> } } };
	};
	responses: Record<string, { description: string; content: { "application/json": { schema: unknown } } }>;
};
type Document = {
	openapi: string;
	info: { title: string; version: string };
	servers: { url: string }[];
	components: { securitySchemes: Record<string, unknown> };
	tags: { name: string }[];
	paths: Record<string, Record<string, Operation>>;
};
// The document's JSON shape is the interface these tests read.
const document = () => openapi("https://example.com") as Document;
const pathFor = (path: string) => `/api${path.replace(/:(\w+)/g, "{$1}")}`;

test("every route is in the OpenAPI document", () => {
	const doc = document();
	for (const route of ROUTES) assert.ok(doc.paths[pathFor(route.path)]?.[route.method.toLowerCase()], route.path);
});

test("the metric and experiment ids say they may contain a slash", () => {
	const doc = document();
	const described = (path: string, method: string, name: string) =>
		doc.paths[path][method].parameters.find((p) => p.name === name)?.description;
	assert.match(described("/api/games/{game}/metrics/{metric}", "get", "metric") ?? "", /may contain "\/"/);
	assert.match(
		described("/api/games/{game}/experiments/{experiment}", "delete", "experiment") ?? "",
		/may contain "\/"/,
	);
	assert.match(described("/api/games/{game}/funnels/{funnel}", "put", "funnel") ?? "", /may contain "\/"/);
	assert.equal(described("/api/games/{game}/metrics/{metric}", "get", "game"), undefined);
});

test("every operation describes its access, parameters and response", () => {
	const doc = document();
	const ids = new Set<string>();
	for (const route of ROUTES) {
		const op = doc.paths[pathFor(route.path)][route.method.toLowerCase()];
		assert.equal(op["x-maywind-role"], route.need);
		assert.deepEqual(op.security, route.need === "public" ? [] : [{ bearer: [] }, { cookie: [] }]);
		assert.equal(op.summary, route.summary);
		assert.equal(op["x-maywind-audit"], route.audit);
		assert.deepEqual(op.tags, [route.path.split("/")[1]]);
		assert.ok(op.operationId);
		assert.ok(!ids.has(op.operationId));
		ids.add(op.operationId);
		for (const [, name] of route.path.matchAll(/:(\w+)/g))
			assert.deepEqual(
				op.parameters.find((p) => p.in === "path" && p.name === name),
				{
					name,
					in: "path",
					required: true,
					...(name === "metric" || name === "experiment" || name === "segment" || name === "funnel"
						? { description: `The ${name} id; it may contain "/".` }
						: {}),
					schema: { type: "string" },
				},
			);
		for (const [name, description] of Object.entries(route.query ?? {}))
			assert.deepEqual(
				op.parameters.find((p) => p.in === "query" && p.name === name),
				{
					name,
					in: "query",
					required: false,
					description,
					schema: { type: "string" },
				},
			);
		for (const [name, description] of Object.entries(route.body ?? {}))
			assert.deepEqual(op.requestBody?.content["application/json"].schema.properties[name], { description });
		const creates =
			route.method === "POST" &&
			["/games", "/users", "/tokens", "/games/:game/shares", "/channels"].includes(route.path);
		assert.ok(op.responses[creates ? "201" : "200"].content["application/json"]);
		for (const code of route.need === "public" ? ["404"] : ["401", "403", "404"])
			assert.deepEqual(op.responses[code].content["application/json"].schema, {
				type: "object",
				properties: { error: { type: "string" } },
				required: ["error"],
			});
	}
	assert.equal(doc.paths["/api/games/{game}/metrics/{metric}"].get.operationId, "getGamesGameMetricsMetric");
});

test("the games route resolves against the server without a duplicate API prefix", () => {
	const doc = document();
	const gamesPath = Object.keys(doc.paths).find((path) => path === "/api/games");
	assert.ok(gamesPath);
	assert.equal(doc.servers[0].url + gamesPath, "https://example.com/api/games");
});

test("public operations describe only their applicable authentication errors", () => {
	const doc = document();
	for (const route of ROUTES.filter((route) => route.need === "public")) {
		const op = doc.paths[pathFor(route.path)][route.method.toLowerCase()];
		assert.equal("401" in op.responses, route.method === "POST" && route.path === "/login", route.path);
		assert.equal("403" in op.responses, false, route.path);
	}
	for (const [path, code] of [
		["/api/login", "401"],
		["/api/login", "429"],
		["/api/invites/{token}", "410"],
	])
		assert.deepEqual(doc.paths[path].post.responses[code]?.content["application/json"].schema, {
			type: "object",
			properties: { error: { type: "string" } },
			required: ["error"],
		});
});

test("every operation reading a body or query documents bad input with the error schema", () => {
	const doc = document();
	for (const route of ROUTES.filter((route) => route.body || route.query)) {
		const op = doc.paths[pathFor(route.path)][route.method.toLowerCase()];
		assert.deepEqual(
			op.responses["400"]?.content["application/json"].schema,
			{
				type: "object",
				properties: { error: { type: "string" } },
				required: ["error"],
			},
			`${route.method} ${route.path}`,
		);
	}
});

test("the document has OpenAPI 3.1 structure and resolvable references", () => {
	const doc = document();
	assert.ok(doc.openapi.startsWith("3.1"));
	assert.deepEqual(doc.info, { title: "Maywind API", version: "1" });
	assert.deepEqual(doc.servers, [{ url: "https://example.com" }]);
	assert.deepEqual(doc.components.securitySchemes, {
		bearer: { type: "http", scheme: "bearer", description: "An API token (mw_…) or the admin token" },
		cookie: { type: "apiKey", in: "cookie", name: "__Host-mw_session" },
	});
	assert.deepEqual(doc.tags.map((t) => t.name).sort(), [...new Set(ROUTES.map((r) => r.path.split("/")[1]))].sort());
	function check(value: unknown) {
		if (!value || typeof value !== "object") return;
		if ("$ref" in value) {
			assert.equal(typeof value.$ref, "string");
			const ref = String(value.$ref);
			assert.ok(ref.startsWith("#/"));
			let target: unknown = doc;
			for (const key of ref.slice(2).split("/")) {
				assert.ok(target && typeof target === "object");
				target = (target as Record<string, unknown>)[key.replace(/~1/g, "/").replace(/~0/g, "~")];
			}
			assert.notEqual(target, undefined, ref);
		}
		for (const child of Object.values(value)) check(child);
	}
	check(doc);
});

test("the public document never reads credentials or data bindings", async () => {
	// This fake Env deliberately has no bindings: any attempt to read one must fail.
	const bindings = new Proxy({} as Env, {
		get(_target, key) {
			if (key === "DEMO_HOST") return "demo.example.com";
			throw new Error(`The public document read ${String(key)}`);
		},
	});
	for (const host of ["example.com", "demo.example.com"]) {
		const request = new Request(`https://${host}/api/openapi.json`, {
			headers: { authorization: "Bearer invalid", cookie: "__Host-mw_session=invalid" },
		});
		const response = await handle(request, bindings);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "private, max-age=300");
		assert.deepEqual(await response.json(), openapi(`https://${host}`));
	}
	const refused = await handle(new Request("https://demo.example.com/api/games"), bindings);
	assert.equal(refused.status, 403);
});

describe("OpenAPI HTTP surface", () => {
	useWorker();
	test("the document needs no sign-in", async () => {
		const reply = await api<Document>("/openapi.json", { token: null });
		assert.equal(reply.status, 200);
		assert.equal(reply.headers.get("cache-control"), "private, max-age=300");
		assert.deepEqual(reply.body, openapi("http://x"));
	});

	test("the demo serves the document and still refuses game data", async () => {
		const bindings = { ...env, DEMO_HOST: "demo.example.com" };
		const doc = await handle(new Request("https://demo.example.com/api/openapi.json"), bindings);
		assert.equal(doc.status, 200);
		assert.equal(doc.headers.get("cache-control"), "private, max-age=300");
		assert.deepEqual(await doc.json(), openapi("https://demo.example.com"));
		for (const [path, method] of [
			["/games", "GET"],
			["/openapi.json", "POST"],
		]) {
			const res = await handle(new Request(`https://demo.example.com/api${path}`, { method }), bindings);
			assert.equal(res.status, 403);
		}
	});
});
