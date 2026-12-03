# Maywind: notes for agents

Game analytics, remote config and A/B tests in one Cloudflare Worker with D1. Read `README.md` first.

Rules that must survive every change:

- **Tenant isolation.** Every row carries `project_id`, and it leads every index. Event data is read only through `projectQuery` in `src/db.ts`, which exposes per-project views (`ev`, `inst`, `asg`, `project`) and refuses real table names. Don't add another read path. Admin tables (configs, experiments, dashboards) are always filtered by `project_id` in `src/config.ts` and `src/api.ts`.
- **Privacy.** Store no IP addresses, user agents or anything that identifies a device or person. Country is the two-letter edge lookup only. Keep invocation logs and traces off.
- **Text from games is untrusted.** Error messages and names are sent by anyone holding a public key. Keep stripping control characters at ingest, render them as text, and keep the untrusted-text note in MCP results.
- **The event address is permanent** once games ship it. Don't change `/v1/e`, `/v1/c` or their payloads in a breaking way; add `/v2/...` instead. Keep `analytics`, `telemetry` and `track` out of hostnames and paths.
- **Self-hostable in one click.** Stay on D1, KV and Workers features that run under `wrangler dev` and that the Deploy to Cloudflare button can provision. One Worker, no hosted-only dependency.
- **Metrics live in the catalogue.** A new metric gets an entry in `src/catalogue.ts` with a plain-language definition and a runner in `src/metrics.ts`. The test that runs every metric with every breakdown must cover it.
- **MCP tools follow jobs, not tables.** Keep it to a handful. Each description says when not to use the tool, each error says how to fix the call, and writes are idempotent or version-guarded.
- **SDK stays dependency-free** and small, and must work on plain web, Capacitor and Electron.
- **Charts** follow the rules in `admin/src/charts.tsx`: one axis, thin marks, a legend for two or more series, a tooltip that lists every series, a table view, and colours that follow the entity (a platform keeps its colour everywhere).

Before finishing: `npm test`, and for anything visible `npm run dev` and look at it in the browser, in both themes. After changing `wrangler.jsonc`, run `npm run types`.

Ask before deploying, creating Cloudflare resources or buying domains.
