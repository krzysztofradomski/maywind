# How Maywind is built

For anyone changing the code: what each file does, how it is tested, and what the pipeline checks. The rules every change must
keep are in [AGENTS.md](../AGENTS.md), and how to send one is in [CONTRIBUTING.md](../CONTRIBUTING.md).

Designed but not built: [the daily summary table](daily-summary.md), which would make charts read far fewer rows.

## The files

| File                                        | What it does                                                                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/index.ts`                              | The Worker: routes `/v1/*` (games), `/api/*` (admin), `/mcp`, and serves the admin app                                                                                         |
| `src/ingest.ts`, `src/validate.ts`          | The event endpoint and remote config download; what is accepted and stored                                                                                                     |
| `sdk/wire.ts`                               | The SDK contract: the wire format, the shared limits and storage names, the one rule for whether an event is acceptable and the variant pick, shared by the SDK and the Worker |
| `scripts/contract.ts`, `sdk/contract.json`  | The contract written out for the SDKs that can't import TypeScript (`pnpm run contract`), with cases and the table of each SDK's calls                                         |
| `sdk/rust/`, `sdk/cpp/`                     | The Rust SDK, and its C ABI with the C and C++ headers and CMake build. `.github/workflows/sdk-release.yml` builds the static libraries on `sdk-v*` tags                       |
| `sdk/swift/`, `Package.swift`               | The Swift SDK. The package manifest sits at the root, where SwiftPM looks for it                                                                                               |
| `sdk/godot/`                                | The Godot addon (`addons/maywind`), with the project its tests and smoke program run in                                                                                        |
| `src/db.ts`                                 | The game store: `projectQuery` (the only way event data is read; queries see views already filtered to one game and may not name the real tables), `append` and `eraseProject` |
| `src/catalogue.ts`, `src/metrics.ts`        | The KPI catalogue and the queries behind it, plus summary, findings and the live feed                                                                                          |
| `src/segments.ts`                           | Segments: rules that pick players, checked and compiled to SQL with named values only, which narrow every metric; and custom funnels' checks                                   |
| `src/saved.ts`                              | Saved segments and funnels: checked, stored and read per game                                                                                                                  |
| `src/errors.ts`, `src/error-types.ts`       | Error groups' statuses (open, resolved, ignored, a note) and regressions, and the shapes the error routes answer with                                                          |
| `src/players.ts`, `src/player-types.ts`     | One player's events by session, and the players seen last, for members who analyse                                                                                             |
| `src/sourcemaps.ts`                         | A build's source maps, kept in KV per game for 90 days; the admin reads stacks through them                                                                                    |
| `src/config.ts`                             | Remote config versions and A/B tests                                                                                                                                           |
| `src/api.ts`                                | Admin JSON API and sign-in                                                                                                                                                     |
| `src/notify.ts`, `src/settings.ts`          | Channels: email through the optional Email Service binding, Slack, Discord and signed webhooks; the Settings and channel routes                                                |
| `src/alerts.ts`, `src/jobs/alerts.ts`       | Alerts: rules over a game's metrics, errors, refused batches and experiments, checked by two jobs that tell the channels                                                       |
| `admin/src/alerts.tsx`                      | The Alerts page: a game's alerts with their state, a form per kind, check now, mute and delete                                                                                 |
| `src/reports.ts`, `src/jobs/reports.ts`     | Scheduled reports: a game's or the portfolio's figures, findings, experiments and errors as plain HTML and text, sent by a job as the member who set them up                   |
| `admin/src/reports.tsx`                     | The Reports page (a game's, and the portfolio's from the Portfolio page): schedule, content, channels, a sandboxed preview, send now                                           |
| `src/export.ts`, `src/export-files.ts`      | Raw events out: a game's events a page at a time by `rid` over a range of days, its installs by id, and the CSV and NDJSON files                                               |
| `admin/src/data.tsx`                        | The Data page: a range, types and format, then Download pages through the raw events API into a file (the save picker, or a Blob)                                              |
| `src/limit.ts`                              | Rate limits: Cloudflare's bindings, or a counter per isolate where there are none (celld)                                                                                      |
| `src/mcp.ts`                                | The MCP server: the JSON-RPC transport for the tools in `src/tools.ts`                                                                                                         |
| `src/tools.ts`                              | The tools AI agents call, over MCP and in the admin: an adapter over the same metric engine the admin uses                                                                     |
| `src/agent.ts`                              | The admin's agent: a tool-calling loop on Workers AI over those tools, for one game, that proposes config changes and never makes them                                         |
| `scripts/agent-eval.ts`                     | The agent eval that chose its default model: ten questions on real Workers AI models, scored on tools and grounded numbers ([doc/agent.md](agent.md))                          |
| `src/demo.ts`                               | The demo game generator                                                                                                                                                        |
| `admin/`                                    | The admin app (Preact, hand-drawn SVG charts, no chart library). `admin/public/_headers` sets its content policy: scripts only from the deployment itself                      |
| `admin/src/explore.tsx`, `segments.tsx`     | The Explore page (any metric, any question, kept in the address) and the Segments page with its rule builder                                                                   |
| `admin/src/funnels.tsx`, `errors.tsx`       | The Funnels page, and the Errors page with its groups, stacks, statuses and notes                                                                                              |
| `admin/src/players.tsx`                     | The Players page: one player's sessions, step by step                                                                                                                          |
| `admin/src/sourcemap.ts`, `stack.tsx`       | Reading a minified stack through source maps (a small decoder, no dependency), and how a stack is shown                                                                        |
| `sdk/maywind.ts`                            | The SDK. The build inlines `sdk/wire.ts`, so what ships is one file                                                                                                            |
| `migrations/`                               | D1 schema. `project_id` is on every per-game row and leads every index. Deployment-wide tables (`users`, `dashboard_templates`, ...) are named in `src/db.ts`                  |
| `content/`, `site/`, `scripts/site.ts`      | The maywind.app website: Markdown pages and facts in `content/`, built into `site/` with one layout and a link check (`pnpm run deploy:site`)                                  |
| `admin/theme.ts`, `example/`                | The script that sets the admin's theme before first paint, and the SDK example page with its script                                                                            |
| `admin/src/demo.ts`, `scripts/demo-data.ts` | The public demo: a mock adapter in the app, and the build step that makes its canned data without any Cloudflare database                                                      |
| `scripts/celld.ts`, `scripts/celld-dev.ts`  | Running on celld: the config and deploy steps, and the local entry that applies migrations ([doc/celld.md](celld.md))                                                          |
| `vite.config.ts`, `scripts/build.ts`        | The build. Vite bundles the admin app and the landing page's script, `tsc` compiles the SDK, and Wrangler bundles the Worker                                                   |

Everything is TypeScript, including the tests and the build scripts: Node 24 and newer run `.ts` files as they are. A test fails if a JavaScript file or a script written inside a page is added.

## Tests

Tests are in two folders. `pnpm test` builds, type-checks and runs both; `pnpm run test:unit` and `pnpm run test:e2e` run one.

| Unit tests (`test/unit/`): one module at a time | What it tests                                                                                                                     |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `validate.test.ts`, `ingest.test.ts`            | What a batch must look like, and the public endpoints games talk to                                                               |
| `db.test.ts`                                    | The game store: one game's rows only, appending, erasing                                                                          |
| `metrics.test.ts`                               | Every metric with every breakdown, and exact headline numbers                                                                     |
| `segments.test.ts`                              | Segment rules: refused definitions, SQL with no value text, every metric narrowed, a segment matching nobody                      |
| `saved.test.ts`                                 | Saved segments and funnels: stored checked, per game only, refused with a fix                                                     |
| `members.test.ts`                               | Daily segment membership: active players only, read back by GET /v1/c, nobody in a deleted segment                                |
| `notify.test.ts`                                | Channels: Email Service's refusals turned into fixes, refused webhook addresses, signed bodies, escaped game text                 |
| `plans.test.ts`                                 | No statement the 5-minute jobs, the export, the status page or a raw events page run reads a growing table whole                  |
| `fx.test.ts`                                    | Exchange rates: the ECB's files read, stored in one statement, a fetch that fails, the fx job's budget, the backfill              |
| `jobs.test.ts`                                  | The job runner (due times, the lease, budgets, the rotation, a game per tick), the experiment review and the daily export         |
| `s3.test.ts`                                    | SigV4 against AWS's published example, signed payloads, S3 error codes and messages turned into fixes                             |
| `alerts.test.ts`                                | Alerts: every kind's sentence and its D1 queries, refused rules, the routes, notify once, remind, resolve, mute                   |
| `reports.test.ts`                               | Reports: what they say, escaped game text, erased games, the queries a report costs, once per slot, lost access, the routes       |
| `errors.test.ts`                                | Error statuses: a status change read and cleaned, statuses per game, regressions                                                  |
| `export.test.ts`                                | Raw events out: every event of a range once while more arrive, short pages for sparse ranges, players, CSV and NDJSON             |
| `wind.test.ts`                                  | The wind field on the admin's Live page: streaks, falls, bursts and breezes                                                       |
| `config.test.ts`                                | Remote config and A/B tests                                                                                                       |
| `api.test.ts`, `mcp.test.ts`, `tools.test.ts`   | The admin API and sign-in; the MCP server; the tools it shares with the agent                                                     |
| `agent.test.ts`                                 | The agent, on a fake Workers AI: tools, proposals, rounds, the daily limits and its D1 queries                                    |
| `agent-eval.test.ts`                            | The agent eval's scorer: what counts as a number, grounding after rounding, each case's check, neurons per answer                 |
| `bytes.test.ts`                                 | Bytes as hex and base64url                                                                                                        |
| `auth.test.ts`                                  | Passwords, sessions and API token authentication, including changes to member access                                              |
| `roles.test.ts`                                 | The four roles, game limits and contained access                                                                                  |
| `permissions.test.ts`                           | Every admin route's access rules and token limits                                                                                 |
| `team.test.ts`                                  | Members, invites, reset links, API tokens and invalidation                                                                        |
| `audit.test.ts`                                 | Audit coverage of every route, recording changes, removing secrets, limiting detail and filtering access                          |
| `upgrade.test.ts`                               | A deployment from before accounts keeps working after the newer migrations, for old and new SDK batches                           |
| `openapi.test.ts`                               | The OpenAPI reference matches the routes, parameters and authentication                                                           |
| `sdk.test.ts`                                   | The built SDK in a pretend browser                                                                                                |
| `sdk-capture.test.ts`                           | The SDK's automatic error capture: uncaught errors, rejections, the rate limit, `errors: false` and opt-out                       |
| `fingerprint.test.ts`                           | Error fingerprints: the same bug groups across builds, players and platforms (JavaScript, Rust and Apple stacks)                  |
| `contract.test.ts`                              | `sdk/contract.json` is up to date, its cases are the TS SDK's answers, and every SDK's API test calls every call it should        |
| `admin.test.ts`                                 | The admin app's helpers and built-in dashboards                                                                                   |
| `site.test.ts`                                  | The website: tags, links and anchors, facts, drafts, sources, no third-party scripts                                              |
| `scripts.test.ts`                               | What the build writes and what `create-project` does                                                                              |
| `limit.test.ts`                                 | Rate limits where there is no Cloudflare binding, and the caller's address they count by                                          |
| `celld.test.ts`, `celld-dev.test.ts`            | The config and deploy steps for celld, and the local celld entry that applies migrations                                          |
| `demo.test.ts`                                  | The demo game generator: live players start from the moment given and end inside the Live page's loop                             |
| `demo-data.test.ts`                             | The public demo's canned data and mock adapter: an answer for every chart, dates that follow today, a Live recording that repeats |

| End-to-end tests (`test/e2e/`): the product through its outer surfaces | What it tests                                                                                                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `stack.test.ts`                                                        | The built project under `wrangler dev`, over HTTP: static files and headers, sign-in, events in, numbers out, MCP                                                              |
| `admin-app.test.ts`                                                    | The whole admin app in a DOM, driving the real Worker: every screen and the charts                                                                                             |
| `example.test.ts`                                                      | The SDK example page: its buttons, through the built SDK, into the Worker                                                                                                      |
| `celld.test.ts`                                                        | The built project on a real `celld dev` node: pages, sign-in limits, events in with a country, config out. Skipped without celld, except on pull requests, where CI players it |
| `native.test.ts`                                                       | The Rust, Swift, Godot and C++ SDKs: each one's smoke program, built with its own toolchain, against the Worker over HTTP. A missing toolchain skips its port, except in CI    |

The other SDKs have their own tests beside them, checked against `sdk/contract.json` and run by their own CI jobs (on `main` only when something in `sdk/` or `Package.swift` changed since the last commit that passed; on every pull request, and when you start the Test workflow by hand): `cargo test` in `sdk/rust`, `swift test` at the root, `godot --headless --path sdk/godot -s test/run.gd`, and `ctest` after a CMake build of `sdk/cpp` with `-DMAYWIND_TESTS=ON`. The Rust and Swift jobs hold `lib.rs` and `Maywind.swift` to 75% of lines and functions (neither toolchain measures branches on stable); GDScript has no coverage tool, so the Godot addon's coverage isn't measured.

`test/worker.ts` is the shared setup for the Worker's tests.

`pnpm run coverage` runs every test and enforces two minimums, on every commit to `main` and every pull request (`.github/workflows/test.yml`):

- Overall: 95% of lines, 85% of functions, 85% of branches.
- Hot paths, each file on its own: 75% of lines, functions and branches. The hot paths are the code every event and every chart goes through (the wire format, validation, the event endpoint, its rate limit, the game store, the router, the metric engine, the config every game downloads (`src/resolve.ts` decides what each install gets on `GET /v1/c`) and the SDK), and what runs every 5 minutes (the job runner, the channels' deliveries and the status page), listed in `hot-paths.c8.json`.

New behaviour is written test first, and a bug fix comes with a test that failed before the fix.

## Formatting, lint and type checks

`pnpm run lint` checks the first three rows and changes nothing; `pnpm run format` applies the formatting and the safe fixes. The pipeline runs all of it before the tests.

| Tool                                           | What it checks                                                                                                                    | Settings                                                     |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Biome                                          | Formatting (tabs, 120 columns) of code, styles, Markdown and the HTML pages; import order; its recommended lint rules             | `biome.jsonc`                                                |
| oxlint                                         | Correctness rules that need the types: a promise nobody awaits, an object turned into text, a method used without its object      | `.oxlintrc.json`                                             |
| knip                                           | Files, exports and dependencies nothing uses                                                                                      | `knip.jsonc`                                                 |
| TypeScript (`pnpm run typecheck`)              | The Worker, the admin app, and the tests and scripts (all in strict mode)                                                         | `tsconfig.json`, `admin/tsconfig.json`, `test/tsconfig.json` |
| actionlint, zizmor (`pnpm run lint:workflows`) | The pipeline's own files: mistakes and security problems. Runs in the pipeline; locally it needs `brew install actionlint zizmor` | `.github/workflows/test.yml`                                 |
| CodeQL                                         | Security bugs in the code, on every commit to `main`, every pull request and weekly; findings go to GitHub's Security tab         | `.github/workflows/codeql.yml`                               |
| OpenSSF Scorecard                              | How the repository itself is kept; the score is [public](https://scorecard.dev/viewer/?uri=github.com/krzysztofradomski/maywind)  | `.github/workflows/scorecard.yml`                            |
| Dependabot                                     | Weekly pull requests for outdated dependencies                                                                                    | `.github/dependabot.yml`                                     |

A pre-commit hook (`.githooks/pre-commit`) runs `pnpm run lint` and `pnpm run typecheck` before each commit, and a
commit-msg hook (`.githooks/commit-msg`) refuses a title that is not
[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) (`fix(api): ...`, `feat!: ...`). `pnpm install`
switches both on in a fresh clone; `git commit --no-verify` skips them once.

Each rule that is switched off, and each place a rule is silenced in the code, says why next to it.

## Dependencies

Installed with pnpm, with these rules in `pnpm-workspace.yaml`: a release is not used until it is a day old, a version with weaker publisher verification than an earlier one is refused, dependencies of dependencies must come from the registry, and only `esbuild` and `workerd` may run player scripts.

## The hosted instance

The instance at app.maywind.app is deployed from this repository with `pnpm run deploy:hosted`, which uses the `hosted` environment in `wrangler.jsonc` (its own database, key-value store and addresses). If you host your own, ignore it.
