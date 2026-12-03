# Maywind

Open game analytics you run yourself, with remote config and A/B tests. Built for indie games on the web, itch.io, iOS and Android (Capacitor) and desktop (Electron/Steam), and for native games through SDKs for Rust, Swift, Godot and C++.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/krzysztofradomski/maywind)

- **Admin app.** An overview that says in plain words what changed, eight default dashboards, a live view, and custom dashboards you build from 47 metrics.
- **Remote config and A/B tests.** Change a number in the admin and players get it on their next launch, with no new build.
- **MCP server.** Claude, ChatGPT, Cursor and other agents can answer "where do players quit?" and tune the config.
- **SDK.** One TypeScript file, no dependencies, about 5 KB compressed.

It is one Cloudflare Worker with a D1 (SQLite) database. One deployment serves every game you make.

**Privacy.** Each install gets a random id that is not tied to a device or a person. Maywind stores no IP addresses and no user agents. It stores a two-letter country code that Cloudflare derives at the edge. Workers invocation logs and traces are off, because they record request metadata. Players can opt out from inside your game.

## Use the SDK

The TypeScript SDK in short; its full docs, and what every SDK shares, are in [sdk/README.md](sdk/README.md).

```ts
import * as maywind from "./maywind.js"; // download it from your admin's Setup page

maywind.init({
	key: "pk_...", // the game's key (public, it ships in the game)
	version: "1.0.0", // your game version
	endpoint: "https://your-maywind.example", // where you deployed Maywind
});

maywind.progress("level-3", "start");
maywind.progress("level-3", "complete", score); // or "fail"
maywind.design("shop:open"); // any custom event, optional number
maywind.purchase("coin_pack", 1.99, "USD"); // real money
maywind.earn("coins", 50, "level_reward"); // in-game currency in
maywind.spend("coins", 200, "powerup"); // and out
maywind.ad("level_end", "show", { network: "admob", revenue: 0.01 });
maywind.error("Boss fight crashed"); // severity: info | warning | error | critical

const speed = maywind.config("level6_wind_speed", 1); // remote config, with a fallback
maywind.onConfig(() => applySettings()); // called when fresh values arrive
maywind.variant("level6_difficulty"); // "control" | "easier" | null

maywind.optOut(true); // stops sending and deletes queued events; remembered
```

**Where it runs is detected.** The platform is the OS (`ios`, `android`, `windows`, `macos`, `linux`, `tvos`, `visionos` or `other`) and the runtime is `browser` or `app` (Electron, Capacitor and Tauri builds are apps). An iPad's Safari counts as `ios`. Only the one word is sent; the Worker never sees the user agent.

**Performance is measured for you.** In a browser, the SDK also records how fast the game loaded (time to first byte, first and largest contentful paint, page load), how it responded (interaction delay, layout shift) and how smoothly it ran (frame rate, share of slow frames), and sends them when the page is hidden. They appear on the Performance dashboard, timings as the 75th percentile. A browser that cannot measure one of them sends the rest. Turn it off with `init({ ..., performance: false })`.

Sessions start on `init` and after the game has been in the background for more than 5 minutes. Events are queued in `localStorage`, sent every 10 seconds and when the page is hidden or closed, and kept for retry while offline (up to 500 events). Remote config is cached, so the last known values work offline. An event the server would refuse (a zero or negative `earn`, a currency that is not three letters, an empty error message, a name with spaces) is dropped by the SDK with a console warning, so it cannot take the rest of its batch with it. If the server refuses a batch anyway (wrong key, a version string with spaces), the SDK logs the reason once.

**Choose the event address once.** Every shipped build sends to it, so it is permanent. Avoid `analytics`, `telemetry` or `track` in the hostname: ad blockers drop requests that contain them.

## Other SDKs

The TypeScript SDK above is the reference. The others are ports of it with the same calls, events, offline queue, sessions and A/B variant pick, checked against it by their tests (`sdk/contract.json`, written from `sdk/wire.ts`). Each detects the OS. A native game tells the Rust and C++ SDKs when it goes to the background (`pause`, `resume`) and when it quits (`shutdown`); Swift and Godot hear that from the app themselves. The design and its reasons are in [sdk/NATIVE.md](sdk/NATIVE.md).

**[Rust](sdk/rust/README.md)** (`sdk/rust`; Bevy, macroquad, Fyrox; Windows, macOS, Linux, iOS, Android):

```rust
maywind::init(maywind::Options { key: "pk_...".into(), version: "1.0.0".into(), endpoint: "https://your-maywind.example".into(), ..Default::default() })?;
maywind::progress("level-3", maywind::Progress::Complete, Some(980.0));
let speed: f64 = maywind::config("level6_wind_speed", 1.0);
maywind::shutdown(); // before exit
```

**[Swift](sdk/swift/README.md)** (Swift Package Manager, this repository's address; iOS 15, macOS 12, tvOS 15, visionOS 1; ships a privacy manifest):

```swift
try Maywind.start(key: "pk_...", version: "1.0.0", endpoint: URL(string: "https://your-maywind.example")!)
Maywind.progress("level-3", .complete, value: 980)
let speed = Maywind.config("level6_wind_speed", default: 1.0)
```

**[Godot 4.2+](sdk/godot/addons/maywind/README.md)** (copy `sdk/godot/addons/maywind` into your project and enable the plugin; every export target, the web included):

```gdscript
Maywind.start({key = "pk_...", version = "1.0.0", endpoint = "https://your-maywind.example"})
Maywind.progress("level-3", "complete", 980)
var speed = Maywind.config("level6_wind_speed", 1.0)
```

**[C and C++](sdk/cpp/README.md)** (`sdk/cpp`: `maywind.h`, and the C++17 wrapper `maywind.hpp` over the Rust SDK, linked as a static library). Prebuilt libraries for Windows, macOS, Linux, iOS and Android are attached to each `sdk-v*` release; or build from source with cargo through CMake (`add_subdirectory(sdk/cpp)`, then link `maywind::maywind`):

```cpp
maywind::init("pk_...", "1.0.0", "https://your-maywind.example");
maywind::progress("level-3", maywind::Progress::Complete, 980);
double speed = maywind::config("level6_wind_speed", 1.0);
maywind::shutdown(); // before exit
```

## Run it locally

Needs Node 24 or newer and [pnpm](https://pnpm.io) 12.

```bash
pnpm install
```

```bash
pnpm test
```

```bash
pnpm run dev
```

`pnpm run dev` builds the admin, applies migrations, starts the Worker and loads a demo game ("Paper Kites": 90 days of players, purchases, errors and an A/B test).

|                  |                                                       |
| ---------------- | ----------------------------------------------------- |
| Admin            | http://localhost:8787 (token `dev`, from `.dev.vars`) |
| Events           | http://localhost:8787/v1/e                            |
| SDK example game | http://localhost:8787/example/                        |

On the Live page of the demo game, "Send demo players" makes simulated players arrive for 90 seconds.

## Deploy to your own Cloudflare account

**One click.** Use the button at the top. Cloudflare copies the repository, creates the D1 database and KV namespace, asks for an `ADMIN_TOKEN` (your admin password; make it long and random, for example the output of `openssl rand -hex 24`) and deploys. Then open the Worker's address, sign in, and either add a game or load the demo game. The button needs this repository to be public.

**By hand.**

1. `pnpm exec wrangler login`
2. Create the database and key store, and paste their ids into `wrangler.jsonc`:

   ```bash
   pnpm exec wrangler d1 create maywind
   ```

   ```bash
   pnpm exec wrangler kv namespace create maywind
   ```

3. Set your admin password: `pnpm exec wrangler secret put ADMIN_TOKEN`
4. Deploy (builds, applies migrations, deploys): `pnpm run deploy`
5. Optional: uncomment `routes` in `wrangler.jsonc` to use your own hostnames, for example `in.example.com` for events and `maywind.example.com` for the admin. Both can point at the same Worker.

The rate limit is per game key, 1000 requests per 10 seconds (`ratelimits` in `wrangler.jsonc`).

The instance at app.maywind.app is deployed from this repository with `pnpm run deploy:hosted`, which uses the `hosted` environment in `wrangler.jsonc` (its own database, key-value store and addresses). If you host your own, ignore it.

**A public demo.** Set the `DEMO_HOST` variable to a hostname (and route that hostname to the Worker) and anyone who opens it sees the admin as a demo, without signing in: the Overview, the Live page and the built-in dashboards for a made-up game, with a note that the data is made up.

The demo never reads the database. Its data is canned: at build time `scripts/demo-data.ts` generates the demo game into an in-memory SQLite database on the build machine, asks the Worker's own API every question the demo's screens ask (each chart, for each period and platform), and saves the answers as static JSON files. In the app a mock adapter (`admin/src/demo.ts`) serves those files in place of the API, moves their dates so the demo always ends today, and replays a short recording of players on the Live page. On the demo's address the API itself answers only "this is the demo" and refuses everything else, token or not. demo.maywind.app is this instance's.

The demo game's key is public (`pk_demo`), so anyone who can reach a deployment can send events into it. Setting the `DEMO_READ_ONLY` variable to `true` refuses those events; loading the demo and "Send demo players" in the admin still work. app.maywind.app has it on. Leave it empty for local use, where the SDK example page sends to the demo game.

## Run it on your own machines (celld)

[celld](https://github.com/denoland/celld) runs Cloudflare Workers applications on machines you run, with the data in your own S3, R2, Google Cloud Storage or Azure bucket. Maywind runs on it from the same `wrangler.jsonc`:

```bash
pnpm run dev:celld
```

tries it locally (http://127.0.0.1:9876, token from `.dev.vars`), and

```bash
CELLD_BUCKET=s3://my-maywind ADMIN_TOKEN="$(openssl rand -hex 24)" pnpm run deploy:celld
```

deploys it to running celld nodes. You put a TLS proxy in front, which also supplies the caller's address and country that Cloudflare's edge gives the Worker; rate limits are counted per node. [doc/celld.md](doc/celld.md) has the details: installing celld, starting nodes, a proxy config, the differences from Cloudflare, and what is and isn't tested.

## Ask your agent

The MCP server is at `/mcp`, behind the admin token. It has seven tools, one per job:

| Tool                 | The question it answers                                                                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_game_report`    | How is my game doing? Where do players quit? Did the new version help?                                                                                   |
| `search_errors`      | What's crashing, and is it fixed in the latest version?                                                                                                  |
| `get_metric`         | How is one number changing? Any of the 47 metrics, day by day, with a breakdown (platform, version, country and, where it applies, name, status or item) |
| `list_games`         | Which games are there?                                                                                                                                   |
| `get_game_config`    | What are the game's live settings?                                                                                                                       |
| `update_game_config` | Change a setting without a new build. Needs the version you read, so two editors can't overwrite each other.                                             |
| `set_up_game`        | Add Maywind to a new game. Safe to retry with the same `idempotency_key`.                                                                                |

```bash
claude mcp add --transport http maywind http://localhost:8787/mcp --header "Authorization: Bearer dev"
```

It is stateless JSON over Streamable HTTP (protocol versions 2025-03-26 to 2025-11-25). Error messages and event names come from game clients, so tool results mark them as untrusted text and control characters are stripped when events arrive.

## What it measures

Every metric has its definition one click away in the admin (the "i" on each chart). The full list is in [src/catalogue.ts](src/catalogue.ts).

| Group         | Metrics                                                                                                                                                           |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engagement    | Daily, weekly and monthly active installs, new and returning installs, stickiness (DAU/MAU), sessions, sessions per install, session length, playtime per install |
| Retention     | Day 1, 3, 7 and 30 retention, retention curve, cohort heatmap                                                                                                     |
| Progression   | Funnel by stage, attempts, completions, fails, win rate                                                                                                           |
| Monetization  | Revenue, purchases, paying installs, daily conversion, ARPDAU, ARPPU, revenue per install by day (LTV), best sellers, ads shown, ad revenue                       |
| Economy       | Currency earned and spent, sources and sinks                                                                                                                      |
| Custom events | Count, installs, value sum and average, top events                                                                                                                |
| Quality       | Error-free sessions, errors by severity, installs hitting errors, top errors                                                                                      |
| Audience      | Platforms, game versions, countries                                                                                                                               |

Retention is strict: an install counts for day N only if it played exactly N days after its first day. Days are UTC. An install is one copy of the game on one device, so one person on two devices counts twice.

## How it is built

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
| `src/config.ts`                             | Remote config versions and A/B tests                                                                                                                                           |
| `src/api.ts`                                | Admin JSON API and sign-in                                                                                                                                                     |
| `src/limit.ts`                              | Rate limits: Cloudflare's bindings, or a counter per isolate where there are none (celld)                                                                                      |
| `src/mcp.ts`                                | The MCP server: an adapter over the same metric engine the admin uses                                                                                                          |
| `src/demo.ts`                               | The demo game generator                                                                                                                                                        |
| `admin/`                                    | The admin app (Preact, hand-drawn SVG charts, no chart library). `admin/public/_headers` sets its content policy: scripts only from the deployment itself                      |
| `sdk/maywind.ts`                            | The SDK. The build inlines `sdk/wire.ts`, so what ships is one file                                                                                                            |
| `migrations/`                               | D1 schema. `project_id` is on every row and leads every index                                                                                                                  |
| `site/`, `wrangler.site.jsonc`              | The maywind.app landing page (`pnpm run deploy:site`)                                                                                                                          |
| `admin/theme.ts`, `example/`                | The script that sets the admin's theme before first paint, and the SDK example page with its script                                                                            |
| `admin/src/demo.ts`, `scripts/demo-data.ts` | The public demo: a mock adapter in the app, and the build step that makes its canned data without any Cloudflare database                                                      |
| `scripts/celld.ts`, `scripts/celld-dev.ts`  | Running on celld: the config and deploy steps, and the local entry that applies migrations ([doc/celld.md](doc/celld.md))                                                      |
| `vite.config.ts`, `scripts/build.ts`        | The build. Vite bundles the admin app and the landing page's script, `tsc` compiles the SDK, and Wrangler bundles the Worker                                                   |

Everything is TypeScript, including the tests and the build scripts: Node 24 and newer run `.ts` files as they are. A test fails if a JavaScript file or a script written inside a page is added.

### Tests

Tests are in two folders. `pnpm test` builds, type-checks and runs both; `pnpm run test:unit` and `pnpm run test:e2e` run one.

| Unit tests (`test/unit/`): one module at a time | What it tests                                                                                                                     |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `validate.test.ts`, `ingest.test.ts`            | What a batch must look like, and the public endpoints games talk to                                                               |
| `db.test.ts`                                    | The game store: one game's rows only, appending, erasing                                                                          |
| `metrics.test.ts`                               | Every metric with every breakdown, and exact headline numbers                                                                     |
| `config.test.ts`                                | Remote config and A/B tests                                                                                                       |
| `api.test.ts`, `mcp.test.ts`                    | The admin API and sign-in; the MCP server                                                                                         |
| `sdk.test.ts`                                   | The built SDK in a pretend browser                                                                                                |
| `contract.test.ts`                              | `sdk/contract.json` is up to date, its cases are the TS SDK's answers, and every SDK's API test calls every call it should        |
| `admin.test.ts`                                 | The admin app's helpers and built-in dashboards                                                                                   |
| `site.test.ts`                                  | The landing page                                                                                                                  |
| `scripts.test.ts`                               | What the build writes and what `create-project` does                                                                              |
| `limit.test.ts`                                 | Rate limits where there is no Cloudflare binding, and the caller's address they count by                                          |
| `celld.test.ts`, `celld-dev.test.ts`            | The config and deploy steps for celld, and the local celld entry that applies migrations                                          |
| `demo.test.ts`                                  | The demo game generator: live players start from the moment given and end inside the Live page's loop                             |
| `demo-data.test.ts`                             | The public demo's canned data and mock adapter: an answer for every chart, dates that follow today, a Live recording that repeats |

| End-to-end tests (`test/e2e/`): the product through its outer surfaces | What it tests                                                                                                                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stack.test.ts`                                                        | The built project under `wrangler dev`, over HTTP: static files and headers, sign-in, events in, numbers out, MCP                                                               |
| `admin-app.test.ts`                                                    | The whole admin app in a DOM, driving the real Worker: every screen and the charts                                                                                              |
| `example.test.ts`                                                      | The SDK example page: its buttons, through the built SDK, into the Worker                                                                                                       |
| `celld.test.ts`                                                        | The built project on a real `celld dev` node: pages, sign-in limits, events in with a country, config out. Skipped without celld, except on pull requests, where CI installs it |
| `native.test.ts`                                                       | The Rust, Swift, Godot and C++ SDKs: each one's smoke program, built with its own toolchain, against the Worker over HTTP. A missing toolchain skips its port, except in CI     |

The other SDKs have their own tests beside them, checked against `sdk/contract.json` and run by their own CI jobs: `cargo test` in `sdk/rust`, `swift test` at the root, `godot --headless --path sdk/godot -s test/run.gd`, and `ctest` after a CMake build of `sdk/cpp` with `-DMAYWIND_TESTS=ON`. The Rust and Swift jobs hold `lib.rs` and `Maywind.swift` to 75% of lines and functions (neither toolchain measures branches on stable); GDScript has no coverage tool, so the Godot addon's coverage isn't measured.

`test/worker.ts` is the shared setup for the Worker's tests.

`pnpm run coverage` runs every test and enforces two minimums, on every commit to `main` and every pull request (`.github/workflows/test.yml`):

- Overall: 95% of lines, 85% of functions, 85% of branches.
- Hot paths, each file on its own: 75% of lines, functions and branches. The hot paths are the code every event and every chart goes through (the wire format, validation, the event endpoint, its rate limit, the game store, the router, the metric engine and the SDK), listed in `hot-paths.c8.json`.

New behaviour is written test first, and a bug fix comes with a test that failed before the fix.

### Formatting, lint and type checks

`pnpm run lint` checks the first three rows and changes nothing; `pnpm run format` applies the formatting and the safe fixes. The pipeline runs all of it before the tests.

| Tool                                           | What it checks                                                                                                                    | Settings                                                     |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Biome                                          | Formatting (tabs, 120 columns) of code, styles, Markdown and the HTML pages; import order; its recommended lint rules             | `biome.jsonc`                                                |
| oxlint                                         | Correctness rules that need the types: a promise nobody awaits, an object turned into text, a method used without its object      | `.oxlintrc.json`                                             |
| knip                                           | Files, exports and dependencies nothing uses                                                                                      | `knip.jsonc`                                                 |
| TypeScript (`pnpm run typecheck`)              | The Worker, the admin app, and the tests and scripts (all in strict mode)                                                         | `tsconfig.json`, `admin/tsconfig.json`, `test/tsconfig.json` |
| actionlint, zizmor (`pnpm run lint:workflows`) | The pipeline's own files: mistakes and security problems. Runs in the pipeline; locally it needs `brew install actionlint zizmor` | `.github/workflows/test.yml`                                 |

A pre-commit hook (`.githooks/pre-commit`) runs `pnpm run lint` and `pnpm run typecheck` before each commit. `pnpm install` switches it on in a fresh clone; `git commit --no-verify` skips it once.

Each rule that is switched off, and each place a rule is silenced in the code, says why next to it.

### Dependencies

Installed with pnpm, with these rules in `pnpm-workspace.yaml`: a release is not used until it is a day old, a version with weaker publisher verification than an earlier one is refused, dependencies of dependencies must come from the registry, and only `esbuild` and `workerd` may run install scripts.

### Event payload

```json
{
	"key": "pk_...",
	"install": "9fb1a80c728f529fbe14c077520877d0",
	"session": "3c0e9d1f2a7b4c58b6e1d0a9f8e7c6b5",
	"platform": "windows",
	"runtime": "browser",
	"version": "1.0.0",
	"ab": { "level6_difficulty": "easier" },
	"events": [
		{ "type": "progress", "name": "level-1", "status": "complete", "value": 1200, "ts": 1796255148036 },
		{ "type": "business", "name": "coin_pack", "value": 1.99, "currency": "USD", "ts": 1796255149036 }
	]
}
```

`platform` is the OS (`ios`, `android`, `windows`, `macos`, `linux`, `tvos`, `visionos` or `other`) and `runtime` is `browser` or `app`; the SDKs detect both.

Types: `session_start`, `session_end`, `progress`, `design`, `business`, `resource`, `ad`, `error`, `perf` (a measurement: `name` such as `lcp` or `fps`, and a `value`). Up to 100 events per batch; timestamps up to 30 days old are accepted. Any invalid event rejects the whole batch with `400`, so the SDK checks names before queueing.

### Known limits

- A batch that was stored but whose response was lost is stored twice on retry. Add event ids with a unique index if that matters.
- Two tabs of one game share one saved queue, so events one tab saved and had not sent yet can be sent by both.
- A game runs at most 10 A/B tests at once.
- Revenue is summed per currency and dashboards show your most used one. There is no currency conversion.
- A/B results use a two-proportion z-test against the first variant and need at least 30 installs per group.
- One admin token signs in to the admin and the MCP server and can see every game. Per-user accounts are not built yet.

## Licence

Not chosen yet.
