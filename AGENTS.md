# Maywind: notes for agents

Game analytics, remote config and A/B tests in one Cloudflare Worker with D1. Read `README.md` first, and use the words in `GLOSSARY.md`.

Rules that must survive every change:

- **Tenant isolation.** Every row carries `project_id`, and it leads every index. `src/db.ts` is the game store, the only module that names the per-project tables. Event data is read only through `projectQuery`, which exposes per-project views (`ev`, `inst`, `asg`, `project`), refuses real table names and takes values by name (`:since` with `{ since }`). Events are written only through `append`, and a game is removed only through `eraseProject`. Don't add another read or write path; a new per-project table goes in `PROJECT_TABLES`. Admin tables (configs, experiments, dashboards) are always filtered by `project_id` in `src/config.ts` and `src/api.ts`.
- **Privacy.** Store no IP addresses, user agents or anything that identifies a device or person. Country is the two-letter edge lookup only. Keep invocation logs and traces off.
- **Text from games is untrusted.** Error messages and names are sent by anyone holding a public key. Keep stripping control characters at ingest, render them as text, and keep the untrusted-text note in MCP results. No page has an inline script (the admin, the example page and the landing page load theirs from files) and `admin/public/_headers` only allows scripts from the deployment itself: keep both.
- **The event address is permanent** once games ship it. Don't change `/v1/e`, `/v1/c` or their payloads in a breaking way; add `/v2/...` instead. The rules both sides follow live in `sdk/wire.ts`, which the SDK build inlines and the Worker imports. Whether an event is acceptable is one function there (`problem`): the SDK drops what it refuses and the Worker rejects it, so change the rule in that one place. Keep `analytics`, `telemetry` and `track` out of hostnames and paths.
- **Self-hostable in one click.** Stay on D1, KV and Workers features that run under `wrangler dev` and that the Deploy to Cloudflare button can provision. One Worker, no hosted-only dependency.
- **Metrics live in the catalogue.** A new metric gets an entry in `src/catalogue.ts` with a plain-language definition and a runner in `src/metrics.ts`. The test that runs every metric with every breakdown must cover it. The Overview's headlines and the MCP tools read from those runners: never write a second query for a number a runner already defines.
- **MCP tools follow jobs, not tables.** Keep it to a handful. Each description says when not to use the tool, each error says how to fix the call, and writes are idempotent or version-guarded.
- **SDK stays dependency-free** and small, and must work on plain web, Capacitor and Electron.
- **Charts** follow the rules in `admin/src/charts.tsx`: one axis, thin marks, a legend for two or more series, a tooltip that lists every series, a table view, and colours that follow the entity (a platform keeps its colour everywhere).

Before finishing: `pnpm run lint` (`pnpm run format` fixes formatting), `pnpm test`, after touching `.github/` also `pnpm run lint:workflows`, and for anything visible `pnpm run dev` and look at it in the browser, in both themes. After changing `wrangler.jsonc`, run `pnpm run types`.

Ask before deploying, creating Cloudflare resources or buying domains.

Tests live in `test/unit/` (one module at a time) and `test/e2e/` (the product through its outer surfaces), one file per module or surface (the tables are in `README.md`). Write the failing test first, then the code; a bug fix comes with a test that failed before the fix. A change to a module comes with a test in that module's file, and a new surface gets a file of its own. `pnpm run coverage` must stay above both minimums (overall, and 75% per file on the hot paths in `hot-paths.c8.json`; a new hot-path file is added to that list); the pipeline in `.github/workflows/test.yml` runs it on every commit to `main`.

Everything is TypeScript: the Worker, the admin app, the SDK, the pages' scripts, the tests and the build scripts (Node runs `.ts` files as they are). It is all checked in strict mode and nothing is typed `any`: a test says which shape it reads from a reply (`api<Summary>(...)`), and a fake that stands in for a browser or Cloudflare object is put in place with `Object.assign` or says in a comment why it is cast. Never add a `.js`, `.mjs` or `.cjs` file, and never write a script inside an HTML page: put it in a `.ts` file the build compiles. A test in `test/unit/scripts.test.ts` fails otherwise.

Dependencies are installed with pnpm under the rules in `pnpm-workspace.yaml`. Don't loosen them, and don't add a package to `allowBuilds` without reading its install script.
