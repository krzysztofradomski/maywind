# Maywind: notes for agents

Game analytics on Cloudflare Workers + D1. Read `README.md` first.

Rules that must survive every change:

- **Tenant isolation.** Every events row carries `project_id`, and it leads every index. The dashboard reads events only through `projectQuery` in `src/db.ts`. Don't add another read path.
- **Privacy.** Store no IP addresses, user agents or anything that identifies a device or person. Keep invocation logs and traces off on the ingest Worker.
- **The ingest address is permanent** once games ship it. Don't change `/v1/e` or the payload in a breaking way; add `/v2/...` instead. Keep `analytics`, `telemetry` and `track` out of hostnames and paths.
- **Self-hostable.** Stay on D1/KV/Workers features that run under `wrangler dev`/workerd. No hosted-only dependency in the core.
- **MCP tools follow jobs, not tables.** Keep it to a handful of tools. Each description says when *not* to use it, and each error says how to fix the call. Writes take an idempotency key. Check routing with a few real prompts after changing a description.
- **SDK stays dependency-free** and small, and must work on plain web, Capacitor and Electron.
- Hostnames and resource ids live in the wrangler configs, not in code (the SDK's single default endpoint is the exception).

Before finishing: `npm test`, and for Worker changes `npm run dev` and check the example page reaches the dashboard. After changing a wrangler config, run `npm run types`.

Ask before deploying, creating Cloudflare resources or buying domains.
