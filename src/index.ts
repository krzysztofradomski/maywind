// Maywind: one Worker for everything.
//   /v1/*   public endpoints games talk to (events in, remote config out)
//   /api/*  admin JSON API            /mcp  MCP server for AI agents       (both check account permissions)
//   the rest is the admin app, served as static assets
// Every 5 minutes the cron trigger (wrangler.jsonc) runs the background jobs that are due (src/jobs.ts).
// On the hostname in DEMO_HOST, if set, the same app opens for anyone as a read-only look at the demo game.
import { handleApi, isDemoHost } from "./api.ts";
import { authenticate } from "./auth.ts";
import { handleIngest } from "./ingest.ts";
import { runDue } from "./jobs.ts";
import { handleMcp } from "./mcp.ts";

export default {
	async fetch(req, env): Promise<Response> {
		const url = new URL(req.url);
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
		return env.ASSETS.fetch(req);
	},
	async scheduled(controller, env) {
		await runDue(env, controller.scheduledTime);
	},
} satisfies ExportedHandler<Env>;
