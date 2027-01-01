// The route table is also the API reference, so documentation follows access rules and handlers.
import packageInfo from "../package.json" with { type: "json" };
import { ROUTES } from "./routes.ts";

export function openapi(origin: string): Record<string, unknown> {
	const paths: Record<string, Record<string, unknown>> = {};
	const tags = new Set<string>();
	for (const route of ROUTES) {
		const path = `/api${route.path.replace(/:(\w+)/g, "{$1}")}`;
		const tag = route.path.split("/")[1];
		tags.add(tag);
		const parameters = [
			...Array.from(route.path.matchAll(/:(\w+)/g), ([, name]) => ({
				name,
				in: "path",
				required: true,
				// The last part of these routes takes the rest of the path, so a "/" is part of the value.
				...(name === "metric" || name === "experiment" || name === "segment" || name === "funnel"
					? { description: `The ${name} id; it may contain "/".` }
					: {}),
				schema: { type: "string" },
			})),
			...Object.entries(route.query ?? {}).map(([name, description]) => ({
				name,
				in: "query",
				required: false,
				description,
				schema: { type: "string" },
			})),
		];
		const creates =
			route.method === "POST" &&
			["/games", "/users", "/tokens", "/games/:game/shares", "/channels"].includes(route.path);
		const responses: Record<string, unknown> = {
			[creates ? "201" : "200"]: {
				description: "JSON response.",
				content: { "application/json": { schema: {} } },
			},
		};
		const errors: Record<string, string> = { 404: "Not found." };
		if (route.need !== "public") {
			errors[401] = "Sign-in required.";
			errors[403] = "Access refused.";
		}
		if (route.method === "POST" && route.path === "/login") {
			errors[401] = "Invalid credentials.";
			errors[429] = "Too many sign-in attempts.";
		}
		if (route.method === "POST" && route.path === "/invites/:token")
			errors[410] = "Invitation expired or already used.";
		if (route.file) Object.assign(errors, { 411: "Content-Length missing.", 413: "The file is too large." });
		if (route.body || route.query || route.file) errors[400] = "Invalid request body or query parameters.";
		for (const [code, description] of Object.entries(errors))
			responses[code] = {
				description,
				content: {
					"application/json": {
						schema: {
							type: "object",
							properties: { error: { type: "string" } },
							required: ["error"],
						},
					},
				},
			};
		const words = `${route.method.toLowerCase()} ${route.path}`.match(/[A-Za-z0-9]+/g)!;
		const operationId = words.map((word, i) => (i ? word[0].toUpperCase() + word.slice(1) : word)).join("");
		paths[path] ??= {};
		paths[path][route.method.toLowerCase()] = {
			summary: route.summary,
			operationId,
			tags: [tag],
			security: route.need === "public" ? [] : [{ bearer: [] }, { cookie: [] }],
			"x-maywind-role": route.need,
			...(route.audit ? { "x-maywind-audit": route.audit } : {}),
			parameters,
			...(route.body
				? {
						requestBody: {
							content: {
								"application/json": {
									schema: {
										type: "object",
										properties: Object.fromEntries(
											Object.entries(route.body).map(([name, description]) => [name, { description }]),
										),
									},
								},
							},
						},
					}
				: {}),
			...(route.file
				? {
						requestBody: {
							required: true,
							content: { "application/json": { schema: { type: "object", description: route.file } } },
						},
					}
				: {}),
			responses,
		};
	}
	return {
		openapi: "3.1.0",
		info: {
			title: "Maywind API",
			version: "version" in packageInfo && typeof packageInfo.version === "string" ? packageInfo.version : "1",
		},
		servers: [{ url: origin }],
		components: {
			securitySchemes: {
				bearer: { type: "http", scheme: "bearer", description: "An API token (mw_…) or the admin token" },
				cookie: { type: "apiKey", in: "cookie", name: "__Host-mw_session" },
			},
		},
		tags: [...tags].map((name) => ({ name })),
		paths,
	};
}
