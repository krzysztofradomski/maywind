// Maywind: one Worker for everything.
//   /v1/*   public endpoints games talk to (events in, remote config out)
//   /api/*  admin JSON API            /mcp  MCP server for AI agents       (both check account permissions)
//   the rest is the admin app, served as static assets
// Every 5 minutes the cron trigger (wrangler.jsonc) runs the background jobs that are due (src/jobs.ts).
//   /status/ and /status.json  the public status page, when Settings (or STATUS_HOST) makes it public
// On the hostname in DEMO_HOST, if set, the same app opens for anyone as a read-only look at the demo game.
import { handleApi, isDemoHost } from "./api.ts";
import { authenticate, isLocal } from "./auth.ts";
import { handleIngest } from "./ingest.ts";
import { runDue } from "./jobs.ts";
import { handleMcp } from "./mcp.ts";
import { serveStatus } from "./status.ts";

// Headers on every reply the Worker writes itself (static assets get theirs from public/_headers). HSTS goes out on
// every real host whatever the scheme the Worker saw, since celld's TLS proxy hands it http; never on localhost.
// The admin API and MCP are for the admin's own pages: never stored, never loaded by another origin.
function secured(res: Response, url: URL): Response {
	const out = new Response(res.body, res);
	if (!isLocal(url)) out.headers.set("strict-transport-security", "max-age=31536000");
	out.headers.set("x-content-type-options", "nosniff");
	if (url.pathname.startsWith("/api/") || url.pathname === "/mcp") {
		out.headers.set("cross-origin-resource-policy", "same-origin");
		if (!out.headers.has("cache-control")) out.headers.set("cache-control", "no-store");
	}
	return out;
}

export default {
	async fetch(req, env): Promise<Response> {
		const url = new URL(req.url);
		const res = await route(req, env, url);
		return res === undefined ? env.ASSETS.fetch(req) : secured(res, url);
	},
	async scheduled(controller, env) {
		await runDue(env, controller.scheduledTime);
	},
} satisfies ExportedHandler<Env>;

async function route(req: Request, env: Env, url: URL): Promise<Response | undefined> {
	if (url.pathname.startsWith("/v1/")) return handleIngest(req, env, url);
	if (url.pathname.startsWith("/api/")) return handleApi(req, env, url);
	if (url.pathname === "/mcp") {
		// Not on the public demo's address: agents use the admin's.
		if (isDemoHost(env, url)) return Response.json({ error: "Not found." }, { status: 404 });
		const principal = await authenticate(req, env);
		if (!principal) {
			return Response.json(
				{ error: "Sign in, or send an API token as Authorization: Bearer <token>." },
				{ status: 401, headers: { "www-authenticate": 'Bearer realm="Maywind"' } },
			);
		}
		return handleMcp(req, env, url.origin, principal);
	}
	if (url.pathname === "/status.json" || url.pathname.startsWith("/status/")) {
		// Public, and about nothing but the deployment itself: no game's name or count. Kept a minute in the edge cache.
		return serveStatus(req, env, url, isDemoHost(env, url));
	}
	return undefined;
}
