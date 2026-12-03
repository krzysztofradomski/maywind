// Maywind: one Worker for everything.
//   /v1/*   public endpoints games talk to (events in, remote config out)
//   /api/*  admin JSON API            /mcp  MCP server for AI agents       (both need the admin token)
//   the rest is the admin app, served as static assets
import { authorized, handleApi } from "./api.ts";
import { handleIngest } from "./ingest.ts";
import { handleMcp } from "./mcp.ts";

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/v1/")) return handleIngest(req, env, url);
    if (url.pathname.startsWith("/api/")) return handleApi(req, env, url);
    if (url.pathname === "/mcp") {
      if (!(await authorized(req, env))) {
        return Response.json({ error: "Send the admin token as Authorization: Bearer <ADMIN_TOKEN>" }, { status: 401, headers: { "www-authenticate": 'Bearer realm="Maywind"' } });
      }
      return handleMcp(req, env, url.origin);
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;
