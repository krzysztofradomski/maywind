# Maywind

Game analytics you run yourself, with remote config and A/B tests. Built for indie games on the web, itch.io, iOS and Android (Capacitor) and desktop (Electron/Steam), and for native games through SDKs for Rust, Swift, Godot and C++.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/krzysztofradomski/maywind)

- **Admin app.** An overview that says in plain words what changed, nine default dashboards, a live view, an Explore page for any question, and custom dashboards you build from 67 metrics. Segments, custom funnels, error groups, read-only share links and a portfolio of every game are described in [What it measures](#what-it-measures).
- **Remote config and A/B tests.** Change a number in the admin and players get it on their next launch, with no new build.
- **MCP server.** Claude, ChatGPT, Cursor and other agents can answer "where do players quit?" and tune the config.
- **SDK.** One TypeScript file, no dependencies, about 7 KB compressed.

It is one Cloudflare Worker with a D1 (SQLite) database. One deployment serves every game you make.

**Privacy.** Each install gets a random id that is not tied to a device or a person. Maywind stores no IP addresses and no user agents. It stores a two-letter country code that Cloudflare derives at the edge. Workers invocation logs and traces are off, because they record request metadata. Players can opt out from inside your game.

Error text comes from the game, so it is cleaned before it is stored, by the SDK and again by the Worker. In an error's message and its detail, URL query strings and fragments are cut off (`https://x.test/a?token=1` becomes `https://x.test/a`), home-folder names become `~` (`/Users/ana/game.ts` becomes `~/game.ts`; the same for `/home/` and `C:\Users\ana\`), and control characters are stripped (detail keeps its newlines and tabs). A message is cut to 300 characters and detail to 4000; a message that was one long token and could not be cleaned is stored as "Message too long to keep". In a URL, text from `://` to the first `/` is its host part: everything in it through its last `@` (the credentials) is dropped, and the URL is cut at its first `?` or `#`, unless that `?` or `#` comes before an `@` of the host part, when a password and a query can't be told apart and the whole URL becomes `scheme://redacted`. Before its first `?` or `#`, a URL ends where another `scheme://` starts, so URLs joined without spaces (by a comma or a quote, say) or nested in another's path each lose their own credentials. URL redaction does not cover: URLs without `scheme://`, with non-ASCII letters in the scheme, or malformed ones (`https:u:p@x`, `//u:p@x`, backslashes for slashes); a control character inside a URL, which becomes a space first, so what follows it is no longer part of the URL (a URL ends at whitespace); percent-encoded or fullwidth delimiters (`%40`, `%3F`, `＠`, `？`); and a password holding a `/` or a space. The samples of refused events that the Setup page shows are cleaned the same way. Keep personal data out of field values and error text anyway: cleaning finds paths and URLs, not names.

## Use the SDK

The TypeScript SDK in short; its full docs, and what every SDK shares, are in [sdk/README.md](sdk/README.md).

```ts
import * as maywind from "./maywind.js"; // from the newest sdk-v* release on GitHub, or your admin's Setup page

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
maywind.error("Boss fight crashed", "critical", { stage: 3 }, err.stack); // severity, fields and a stack trace are optional
maywind.playable(); // call once the game can be played: sends the time since init, as the `boot` measurement

const speed = maywind.config("level6_wind_speed", 1); // remote config, with a fallback
maywind.onConfig(() => applySettings()); // called when fresh values arrive
maywind.variant("level6_difficulty"); // "control" | "easier" | null

maywind.optOut(true); // stops sending and deletes queued events; remembered
```

**Fields.** `progress`, `design`, `purchase`, `earn`, `spend`, `ad` and `error` take an optional last argument of named values: `maywind.design("shop:open", undefined, { hero: "mage", stage: 3, boss: false })`. An event carries up to 16; a value is text, a finite number or true/false. The SDK drops an event whose fields break the rules, and cuts text to 100 characters.

**Errors are caught for you.** In a browser, `init` reports uncaught errors and unhandled promise rejections, with their stack, at most 10 a minute. It leaves the browser's own handling alone and respects `optOut`. The opaque cross-origin "Script error.", which says nothing, is ignored. Turn this off with `init({ ..., errors: false })`; `error(...)` calls always work. Errors with the same message and the same first line of your own code share a fingerprint, so one bug counts once however many players hit it. A minified web bundle groups less well across builds: its function names change from one build to the next, so the same bug in two builds can count as two.

**Where it runs is detected.** The platform is the OS (`ios`, `android`, `windows`, `macos`, `linux`, `tvos`, `visionos` or `other`) and the runtime is `browser` or `app` (Electron, Capacitor and Tauri builds are apps). An iPad's Safari counts as `ios`. Only that one word is in an event; the Worker never reads the user agent.

**Performance is measured for you.** In a browser, the SDK also records how fast the game loaded (time to first byte, first and largest contentful paint, page load), how it responded (interaction delay, layout shift) and how smoothly it ran (frame rate, share of slow frames), and sends them when the page is hidden. They appear on the Performance dashboard, timings as the 75th percentile. A browser that cannot measure one of them sends the rest. Turn it off with `init({ ..., performance: false })`.

Sessions start on `init` and after the game has been in the background for more than 5 minutes. Events are queued in `localStorage`, sent every 10 seconds and when the page is hidden or closed, and kept for retry while offline (up to 500 events). Remote config is cached, so the last known values work offline. An event the server would refuse (a zero or negative `earn`, a currency that is not three letters, an empty error message, a name with spaces) is dropped by the SDK with a console warning, so it cannot take the rest of its batch with it. If the server refuses a batch anyway (wrong key, a version string with spaces), the SDK logs the reason once. The Health card on the Setup page shows what was refused and why ([Integration health](#integration-health)).

**Choose the event address once.** Every shipped build sends to it, so it is permanent. Avoid `analytics`, `telemetry` or `track` in the hostname: ad blockers drop requests that contain them.

## Other SDKs

The TypeScript SDK above is the reference. The others are ports of it with the same calls, events, offline queue, sessions and A/B variant pick, checked against it by their tests (`sdk/contract.json`, written from `sdk/wire.ts`). Each detects the OS. A native game tells the Rust and C++ SDKs when it goes to the background (`pause`, `resume`) and when it quits (`shutdown`); Swift and Godot hear that from the app themselves. The design and its reasons are in [sdk/NATIVE.md](sdk/NATIVE.md).

**[Rust](sdk/rust/README.md)** (`sdk/rust`; Bevy, macroquad, Fyrox; Windows, macOS, Linux, iOS, Android):

```rust
let mut options = maywind::Options::new("pk_...", "1.0.0");
options.endpoint = "https://your-maywind.example".into();
maywind::init(options)?;
maywind::progress("level-3", maywind::Progress::Complete, Some(980.0), None);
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

`pnpm run dev` builds the admin, applies migrations, starts the Worker and loads a demo game ("Paper Kites": 90 days of players, purchases, errors and an A/B test). It needs no Cloudflare login, so the agent can't answer there (Workers AI only runs on Cloudflare); `pnpm run dev -- --ai` connects it to your account (wrangler asks you to sign in).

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

The rate limit is per game key, 5000 requests per 10 seconds, 250 of them from one sender (an address, or an IPv6 /56) (`ratelimits` in `wrangler.jsonc`).

The instance at app.maywind.app is deployed from this repository with `pnpm run deploy:hosted`, which uses the `hosted` environment in `wrangler.jsonc` (its own database, key-value store and addresses). If you host your own, ignore it.

**A public demo.** Set the `DEMO_HOST` variable to a hostname (and route that hostname to the Worker) and anyone who opens it sees the admin as a demo, without signing in: the Overview, the Live page and the built-in dashboards for a made-up game, with a note that the data is made up.

The demo never reads the database. Its data is canned: at build time `scripts/demo-data.ts` generates the demo game into an in-memory SQLite database on the build machine, asks the Worker's own API every question the demo's screens ask (each chart, for each period and platform), and saves the answers as static JSON files. In the app a mock adapter (`admin/src/demo.ts`) serves those files in place of the API, moves their dates so the demo always ends today, and replays a short recording of players on the Live page. The public demo answers only `GET /api/me` and `GET /api/openapi.json`, and refuses everything else. demo.maywind.app is this instance's.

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

## Members and roles

Members are people who use the admin. Invite them from Team. Each member has a role and access to all games or a list of selected games (up to 200 existing game ids).

- **Viewer.** Reads metrics, dashboards, live events, remote config and experiment results. Cannot change them.
- **Editor.** Reads everything a viewer can, saves and deletes custom dashboards, publishes remote config, and saves and deletes experiments.
- **Admin.** Does everything an editor can, renames and deletes games, and manages members within their own access. Can add games only with access to all games. Loading the demo needs access to the demo game.
- **Owner.** Does everything an admin can, across all games, regardless of the selected games list. Can give any role, including owner.

Access is **contained**: a member can only give or change access they have. An admin cannot change a member whose role is higher or whose games extend beyond theirs. The new access must also fit within the admin's own role and games. A member cannot change their own role or games.

The admin token (`ADMIN_TOKEN`) is the break-glass owner: it can recover access and manage every game and member. A deployment with no members works as before: sign in with the admin token.

**Cloudflare Access instead of passwords.** Set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` and put a Cloudflare Access application in front of the admin's address: members then sign in through Access (Google, GitHub, a one-time PIN...), and the Worker checks the token Access adds to each request and matches its email to a member. There are no passwords, invite links or Worker sessions. Getting through Access makes no one a member: the first owner is added once with the admin token, and the sign-in page shows the command. API tokens and the admin token still work as Bearer headers. The guide is [content/docs/self-hosting/cloudflare-access.md](content/docs/self-hosting/cloudflare-access.md).

### Invites and reset links

An invite or reset link is shown once. Copy it and send it to the member. An invite lasts 7 days; a reset link lasts 1 day. The member follows it to set a password of at least 12 characters. Each link works once. A new link replaces older unused links of the same kind for that member.

Any change to a member ends their sessions, their unused links, and the unused links they issued. A link also stops working if its issuer can no longer manage that member. Links issued with the admin token are not rechecked later, even if `ADMIN_TOKEN` changes. To rotate a link, issue a new one; changing `ADMIN_TOKEN` alone does not replace it.

Changing `ADMIN_TOKEN` signs every member out, because sessions are signed with it. Tokens made with the admin token survive the change, so after a leak, revoke the tokens that have no member on the Tokens page.

Signing in runs one PBKDF2 derivation (about 10 ms of CPU), so on the Workers Free plan, check that sign-in succeeds after deploying.

## API tokens

Create an API token on Tokens while signed in. It starts with `mw_…`, is shown once, and is stored only as a SHA-256 hash. Copy it before dismissing it. Choose a role no higher than yours, games within yours, whether writes are allowed, and an optional expiry. You can revoke it on Tokens.

A token never has more access than its member has now. Reducing the member's role or games reduces the token's access too; disabling the member stops it. Tokens made with the admin token have no member to check against.

Tokens can read and, with writes allowed and the right role, save dashboards, tune remote config and experiments, or manage games. They can't invite, change or reset members, or create tokens. They can list members (with `manage_team` and writes allowed) and revoke tokens. Turning writes on does not add permissions to the chosen role. API tokens keep working without `ADMIN_TOKEN` set; sessions need it.

For MCP, use the same command with your API token:

```bash
claude mcp add --transport http maywind http://localhost:8787/mcp --header "Authorization: Bearer mw_…"
```

## Audit log

The audit log records every successful change through the admin API or MCP: who made it, what they did, when, the game and the target, where they apply. This includes changes to games, dashboards, remote config, experiments, members and tokens, and accepting an invite or reset link. It never records passwords, tokens or their hashes. Detail is limited to 2 KB; larger detail is shortened and marked as truncated. Published config version metadata is kept in addition to that limit.

Owners and the admin token can read the whole log. Admins with all games can too. An admin limited to selected games sees only those games' entries, without deployment-wide entries. Editors and viewers cannot read it. An API token with an admin or owner role and writes allowed can read it within the same limits. Deleting a game keeps its audit history. Audit writes are separate from the change: if recording fails, the change still succeeds and the log can have a gap.

## REST API

The **Metrics API** reads game metrics. The **Organisation API** manages members and API tokens. Both are free on every deployment.

`GET /api/openapi.json` returns the OpenAPI reference without signing in. It is generated from the same route table that checks access. Protected routes accept `Authorization: Bearer <token>` (an API token or the admin token), or the `mw_session` cookie from signing in. The public demo answers only `GET /api/me` and `GET /api/openapi.json`, and refuses everything else.

For example, read daily players with an API token. Replace `GAME_ID` with one of your token's games and `mw_…` with the token:

```bash
curl 'https://your-maywind.example/api/games/GAME_ID/metrics/dau?from=2026-12-01&to=2026-12-04' \
  --header 'Authorization: Bearer mw_…'
```

## Ask your agent

Two ways to ask: the chat built into the admin, and your own AI client over MCP. Both answer from the same metric engine, with the same roles and game limits.

### The chat in the admin

Press ⌘J (Ctrl+J elsewhere) on a game, or use the sidebar button. Ask "where do players quit?", "what changed this week?" or "is the A/B test done?". The agent reads the game's numbers with the same tools as MCP, shows the steps it took, and answers in a few lines with links to the admin page that shows them. On a finding or a chart, "Ask about this" opens the chat with the question filled in.

It never changes anything. For "make level 6 easier" it proposes a config change: a proposal, shown as a diff, key by key. A member who can tune the game (an editor, admin or owner) presses Apply, which publishes it as that person through the same version-guarded route as the Config page. If the config changed in the meantime, nothing is published. Viewers can ask but get no Apply button.

It runs on this deployment's own Workers AI, or on an OpenAI-compatible provider you name, so there is no per-seat message cap: you set a daily limit in Settings → AI. It isn't on the public demo or on share links. How it works, its limits and how it was tested: [doc/agent.md](doc/agent.md).

**Turn it on or off.** The agent needs the `ai` binding in `wrangler.jsonc` (`"ai": { "binding": "AI" }`, already there; deploy again after adding it). Without it the chat button explains how to enable it. `AI_MODEL` names the Workers AI model; empty uses the default, chosen by an eval. Settings → AI (owners and admins with access to every game) sets the daily limits: 200 messages for the deployment and 50 for each member, shared with the API tokens they made (a token made with the admin token has its own). A limit of 0 turns the agent off. To use another provider instead (OpenAI, OpenRouter, your own Ollama or vLLM), set `AI_BASE_URL` to its OpenAI-compatible API, `AI_API_KEY` to its key and `AI_MODEL` to one of its models: then it wins over the binding. celld has no Workers AI, so there that is the way ([doc/agent.md](doc/agent.md#another-provider)). Locally, `pnpm run dev` has no Cloudflare login, so the agent can't answer; `pnpm run dev -- --ai` connects it to your account.

**Cost.** Workers AI gives 10,000 neurons a day free (on Workers Free and Paid), reset at 00:00 UTC; on Workers Paid, more costs $0.011 per 1,000 neurons ([pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)). With the default model an answer used 128 neurons on average in the eval, so the free allocation covers about 78 answers a day. Other models cost more: see the table in [doc/agent.md](doc/agent.md). When the allocation is used up the agent says so and answers again after 00:00 UTC.

### MCP

The MCP server is at `/mcp`, behind an API token or the admin token. Its tools follow the same role and game limits as the admin API. It has eight tools, one per job:

| Tool                 | The question it answers                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_game_report`    | How is my game doing? Where do players quit? Did the new version help?                                                                                                                            |
| `search_errors`      | What's crashing, and is it fixed in the latest version?                                                                                                                                           |
| `get_metric`         | How is one number changing? Any of the 67 metrics, by day or hour, with a breakdown (platform, version, country and, where it applies, name, status, item or event field) and an optional segment |
| `list_games`         | Which games are there?                                                                                                                                                                            |
| `get_game_config`    | What are the game's live settings, rules and experiments (with each one's audience and traffic)?                                                                                                  |
| `get_experiment`     | Did the test work? An experiment's plan, results and verdict, the same as the admin shows.                                                                                                        |
| `update_game_config` | Change settings, or replace the config's rules, without a new build. Needs the version you read, so two editors can't overwrite each other.                                                       |
| `set_up_game`        | Add Maywind to a new game. Safe to retry with the same `idempotency_key`.                                                                                                                         |

```bash
claude mcp add --transport http maywind http://localhost:8787/mcp --header "Authorization: Bearer dev"
```

It is stateless JSON over Streamable HTTP (protocol versions 2025-03-26 to 2025-11-25). Error messages and event names come from game clients, so tool results mark them as untrusted text and control characters are stripped when events arrive.

The admin's chat offers the read tools and, instead of `update_game_config`, `propose_config_change`: a model never publishes by itself. Your own MCP client does publish when you tell it to, so give it a token with the role you want it to have.

## What it measures

Every metric has its definition one click away in the admin (the "i" on each chart). The full list is in [src/catalogue.ts](src/catalogue.ts).

| Group         | Metrics                                                                                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engagement    | Daily, weekly and monthly players, new and returning players, stickiness (DAU/MAU), sessions, sessions per player, session length, playtime per player; the distribution of session length, sessions and playtime per player |
| Retention     | Day 1, 3, 7 and 30 retention, retention curve, cohort heatmap, retention from any start event to any return event (`start=` and `back=`)                                                                                     |
| Progression   | Funnel by stage, custom funnels, attempts, completions, fails, win rate, the distribution of attempts per stage                                                                                                              |
| Monetization  | Revenue, purchases, paying players, daily conversion, ARPDAU, ARPPU, revenue per player by day (LTV), best sellers, ads shown, ad revenue, the distribution of spend per paying player                                       |
| Economy       | Currency earned and spent, sources and sinks                                                                                                                                                                                 |
| Custom events | Count, players, value sum and average, top events, the distribution of an event's value or of a field's, the feature matrix                                                                                                  |
| Quality       | Error-free sessions, errors by severity, players hitting errors, top errors                                                                                                                                                  |
| Performance   | Page load, interaction and frame-rate measurements in browsers; boot time and memory use                                                                                                                                     |
| Audience      | Platforms, game versions, countries                                                                                                                                                                                          |

Retention is strict: a player counts for day N only if they played exactly N days after their first day. Days are UTC. Maywind knows a player as an install, one copy of the game on one device, so one person on two devices counts twice. In a browser it is one browser at one web address, and a player whose browser storage was cleared counts as new: see [what counts as an install](content/docs/analysis/retention.md#what-counts-as-an-install).

### Distributions, the feature matrix and performance

- **Distributions.** A distribution draws a number as bars: each bar counts the sessions or players whose value fell in a range, with a line at the median and the 90th percentile in the tooltip. An average hides a few very long sessions or a few big spenders; a distribution shows them. Bars run from the 1st to the 99th percentile in 20 bins, on a log scale when the values span orders of magnitude. Counts of whole things (attempts, sessions) use whole-number bins. A distribution sorts at most 200,000 values and says so when it used fewer than all.
- **Feature matrix.** Each custom event is a point: across, reach (the share of the period's active players who did it); up, frequency (times per active day among the players who did it). Top right is core, top left niche power use, bottom right tried once, bottom left rare. It shows the 50 most reached events; end a name with `*` to look at a family.
- **Boot time and memory.** `boot` is the time from `init` to `playable()`, so it covers native and engine games that have no page load. `memory_mb` is the memory a game was using when it measured itself, which the native SDKs send. Both are reported as the 75th percentile, like the other performance measurements.
- **By the hour.** Metrics marked hourly (active and new players, sessions, revenue, purchases, ads shown, currency earned and spent, event count and errors) can be charted by the hour, UTC, over up to 14 days: `grain=hour`. Today's hours stop at the current hour, so the hours still to come don't count as zeros. An hour's active players are the different players who sent something in that hour, so hours do not add up to the day.

### Remote config rules

A config has base values and, on top, up to 20 rules, each with an audience, a rollout percent and values. A player gets the base values with the values of every rule they are in, applied in order, so a later rule wins a key two rules both set. The audience is conditions on platform, runtime, version or country (matching all or any), or a saved segment; no audience means everyone. The rollout is a whole percent of players, from 0 to 100, chosen by a stable hash of the install id so the same players stay in as it grows. Rules are published with the values, as one version; publishing values alone keeps the current rules. Agents can read and replace them through `get_game_config` and `update_game_config` (`rules`).

### Experiments

An experiment splits players into 2 to 6 variants by weight. Its **audience** (who can be in it) and **traffic** (the percent of that audience that is) pick who is in the test; the rest keep the base config. Each experiment has a **plan**: the primary metric it is judged on (its goal event, D1, D7, payers, revenue per player or stages per player), the **minimum detectable effect** (the smallest relative change worth finding, 0.1 is 10%), and what to do on its own. The page shows the **sample size** the plan needs per variant and the **days left** at the game's current rate of new players.

The **verdict** says in a sentence whether the test is still collecting, has a winner or a loser, shows no difference, hurts a guardrail or has a broken split, and what to do next (wait, stop, roll out). It is computed from the same results the page shows, and `get_experiment` returns it to agents. Each test judged is one more statement in the list's batch of D1 reads, so the list (`GET /games/:game/experiments`) judges the running tests and the 20 most recently stopped; older stopped tests come with `results` and `verdict` null, and `get_experiment` still judges any one of them. To **roll out a winner**, send its variant to a percent of players from the A/B tests page: at 100 its values join the base values, below that they become a rule `exp:<id>` with the test's audience. The new config version and the experiment's stop are written to D1 together, and the publish is version-guarded like any other.

With `auto` set to `stop` or `rollout` in the plan, a daily review (`reviewExperiments`) tells you when the answer is clear: under `rollout` that a winner is ready to roll out, and otherwise that the test can be stopped. It never stops a test or rolls out a winner itself, since a verdict rests on events anyone with the game's public key can send. A guardrail or a broken split is noted in the audit log for a person to look at. The review also writes the live config again when the copy games download is behind D1 (a KV write that failed after a member's rollout or stop).

**Method.** Each variant is compared with the first (the control) at 0.05: a two-proportion z-test for rates (retention, payers, goal), and Welch's z-test on the mean for revenue and stages per player. A sample ratio mismatch check (chi-square of the players each variant got against its weights) flags a broken split before any result is trusted. Before the planned sample is in, a variant is called a winner or a loser only at p < 0.001, each on its own. Guardrails are D1 retention and error-free sessions: the winner named is the best significant variant that hurts neither, and when every significant variant hurts one, that is reported as a guardrail, not a win. A group needs at least 30 players. There is no correction for several variants.

Error-free sessions are treated as independent observations, although one player's sessions are not: a known simplification, so that metric's guardrail is a little overconfident.

### Segments

A segment is a saved set of rules that picks players. Narrowing a chart to one filters every metric to those players; it does not split the chart (a breakdown does that). The rules:

- an attribute: platform, runtime, version or country is, or is not, one of a list
- first seen: within N days, or between two dates
- did an event: at least or at most some times, within N days
- did not do an event
- spent: at least, or less than, an amount, optionally in one currency
- an event field compared to a value

A segment matches `all` of its rules or `any` of them, and has up to 10. An event is picked by type, and optionally by name (end it with `*` for a prefix) and status. Save segments on the Segments page, pick one in the filter bar, or compare up to four saved segments side by side as lines. Some rules read in ways worth knowing:

- "Spent" without a currency adds amounts as they are across currencies: a segment rule doesn't convert, even with a [reporting currency](#reporting-currency) set.
- "Within N days" counts back from the last day of the chart's period.
- A rule that reads events (did, did not, spent and field) without "within N days" looks at the 365 days before the last day of the chart's period, never further back.
- Field rules with `>` or `<` match only fields stored as numbers. `=` and `!=` are strict about type, so the text "50" is not the number 50.

### Funnels

A custom funnel is 2 to 10 steps, each an event picked as above, and a window of 1 to 720 hours. For the players who did step 1 in the period, it shows how many then did each next step, in order, with the share converted from the first step and from the step before, and the median time between steps. The window starts at a player's first step-1 event in the period, and a step must come strictly after the one before it. A player that does step 1 again later does not restart its window, so one that retries and then converts is not counted. Funnels are saved on the Funnels page and run as the `custom_funnel` metric. The funnel by stage is separate and unchanged.

### Retention from any event

`event_retention` takes a start event and a return event (`start=` and `back=`, each a type with an optional name and status; `session_start` is any launch). Of the players who did the start event in the period, counted from each one's first time doing it, it shows the share that did the return event exactly N days later. A day with fewer than 15 eligible players is left empty.

### Breakdown by event field

Metrics that take an event name can be split by one of that event's fields (`dim=field` with `field=<name>`): revenue by `hero`, fails by `difficulty`. The seven values that weigh most are drawn and the rest are folded into "Other". A game's field names are read from its newest events.

### Explore

The Explore page asks any metric any question: pick a metric, split it, filter it, narrow it to a segment or compare up to four, by day or by hour, and, for the metrics that need them, pick a saved funnel or the start and return events. The whole question is in the address, so a reload or a copied link shows the same chart, and "Add to dashboard" keeps it as a chart.

### Errors

The Errors page lists error groups: errors with the same fingerprint (or the same message, when sent without one), with counts, versions, platforms, the last five stack traces and a note. A group is open, resolved or ignored. Resolving a group records when, and the versions it had been seen in; if it is later seen in a version it was not resolved in, it is **regressed** and listed first. Setting the status a group already has changes only its note, so editing a note never clears a regression; "resolve again" records the versions seen so far afresh. A group that has been quiet for 90 days or more cannot be resolved. Statuses belong to one game.

### Arranging dashboards

Editors and higher put a game's dashboards in order and hide the ones it doesn't need, built-in ones included, on the Arrange page in the sidebar (`PUT /api/games/<game>/dashboards` with `order` and `hidden`, two lists of dashboard ids). Everyone who sees the game gets the same arrangement. A hidden dashboard only leaves the sidebar: its address, share links and the command palette still open it.

### Dashboard templates

Any dashboard can be saved as a template that every game can start a dashboard from. Owners, and admins with access to all games, save and delete templates; editors and higher list them (a template carries the names and ids of the game it was saved in). An owner's API token with writes may save and delete them too. A chart whose segment or funnel the new game does not have shows as deleted there. Deleting a template leaves the dashboards made from it.

### Share links

An editor or higher, signed in, can share a custom dashboard read-only (a built-in dashboard is shared once duplicated). The link, `/#/s/<token>`, is shown once. Its token stays in the address's hash, goes out only in the `x-maywind-share` header, and is stored as a hash. A link opens that dashboard alone, with no sign-in, and can change only the period and the filter bar: it cannot ask for other segments, funnels or fields, and cannot reach errors, config, members or any write. A link can expire (1 to 365 days) and can be revoked, which takes effect at once. It stops working when the member who made it is disabled or deleted or loses access to the game. Requests with a share link are limited to 300 a minute per address (several viewers behind one office address share it) (a dashboard's page load is one per chart and a few more). A link made with the admin token, or by a member before their sessions were reset, keeps working until revoked. API tokens cannot make links.

### Portfolio

The Games page shows every game you can see side by side: daily active (the average of daily players over the period, not the period's distinct active players who the Overview shows), new players, day 1 and day 7 retention, sessions, revenue and error-free sessions, each against the period before, for the last 7 or 30 days, with a 7-day sparkline. The Total row adds counts across games, and revenue within one currency only, unless a [reporting currency](#reporting-currency) is set: then every game's revenue is in it, and the Total is one sum. Each game's row is a request of its own (`GET /api/games/<id>/portfolio`), so the page stays within D1's queries per request however many games there are.

### Reporting currency

Settings > Reporting currency picks one currency for revenue across the deployment, from the euro and the currencies the European Central Bank publishes a daily rate for (`PUT /api/settings/currency` with `{ "currency": "USD" }`, or `null` to keep each currency separate; it needs `manage_team`). Every purchase is then converted at the ECB's rate for its day, or the latest one before it on weekends and holidays, and revenue, ARPDAU, ARPPU, revenue per player, best sellers, spend per paying player, the summary, A/B test results, alerts, reports, the MCP report and the Portfolio's Total are all in that currency. A purchase in a currency the ECB doesn't publish is left out, and the result's note names the currency. Setting it fetches the ECB's last 90 days of rates at once; the `fx` job then fetches the day's rates at 16:30 UTC. Those requests are plain downloads of the ECB's public files and send nothing about your games or players. Unset, nothing is fetched and revenue stays in each currency, as before. The raw events API, the downloads and the bucket export are never converted: each event keeps its own `currency` and `value`.

## Data

Your data is yours: read it through the API, download it, or have it written to your own bucket every day.

### Raw events API

`GET /api/games/<game>/events` returns a game's events a page at a time, in the order they arrived: `{ "events": [...], "next": "q3Zk0v…" }`. `from` and `to` (UTC days, `YYYY-MM-DD`, by each event's own time) are required and at most 92 days apart; `types` narrows to some event types (comma-separated); `limit` is 1 to 10,000 and defaults to 1,000. Ask again with `after=<next>`, sent as it came (the cursor is opaque), and the same range until `next` is `null`. A page reads `limit` of the game's events and returns the ones in your range and types, so it can hold fewer than `limit`, even none, while `next` is set: keep going until `next` is `null`. Paging ends at the range's last event when the first page was read, so events written later for those days (from a device that was offline) come in a later download of the range. It needs an API token or session that may analyse the game (see [API tokens](#api-tokens)).

```bash
curl 'https://your-maywind.example/api/games/GAME_ID/events?from=2026-12-01&to=2026-12-07&types=business&limit=1000' \
  --header 'Authorization: Bearer mw_…'
# { "events": [ { "install": "…", "type": "business", … } ], "next": "q3Zk0v…" }
curl 'https://your-maywind.example/api/games/GAME_ID/events?from=2026-12-01&to=2026-12-07&types=business&limit=1000&after=q3Zk0v…' \
  --header 'Authorization: Bearer mw_…'
```

`GET /api/games/<game>/installs` pages a game's installs the same way, by install id (`after` is the previous `next`, an install id). Every field of an event and an install is listed in [doc/data.md](doc/data.md).

### Download

The Data page downloads any range of a game's events as CSV (for a spreadsheet, with the event's `fields` as one JSON column) or NDJSON (for a warehouse). The browser pages through the API above and writes the file itself, 2,000 events a request: a size chosen to keep each request within Workers Free's 10 ms of CPU, not measured there.

### Bucket export

Every day at 02:00 UTC the `export` job writes each selected game's events of the day before, and the installs first seen that day, to your own bucket as gzipped NDJSON:

```
<prefix>/<game>/events/YYYY/MM/DD-0001.ndjson.gz
<prefix>/<game>/installs/YYYY/MM/DD-0001.ndjson.gz
```

A file holds at most 50,000 events; a bigger day has `-0002`, `-0003`… The installs files are each day's new installs, so together they are the install log. The fields and recipes for BigQuery, DuckDB, ClickHouse and Metabase are in [doc/data.md](doc/data.md).

Set it up:

1. Make a bucket, and a key that can write to it: an R2 API token with Object Read & Write, an AWS IAM user, or a Google Cloud Storage HMAC key.
2. Put the key in the Worker's secrets (they are never saved in Settings): `pnpm exec wrangler secret put EXPORT_S3_KEY_ID` and `pnpm exec wrangler secret put EXPORT_S3_SECRET`. On celld, set both in the environment of `pnpm run deploy:celld` ([doc/celld.md](doc/celld.md)).
3. In Settings > Data choose the target and fill in the bucket. For an S3-compatible store, the endpoint is the store's https origin (`https://s3.eu-west-1.amazonaws.com`, `https://<account id>.r2.cloudflarestorage.com` or `https://storage.googleapis.com`), the bucket, and the region (`auto` for R2 and Google Cloud Storage). Choose a prefix and the games to export (every game by default). Or use R2 through a binding: `pnpm exec wrangler r2 bucket create maywind-exports`, uncomment the `r2_buckets` block in `wrangler.jsonc`, deploy again, and choose R2.
4. Press Test: it writes `<prefix>/.maywind-test` and deletes it, and says what to fix when it can't.

Settings > Data shows the last run: the day, the files written, and the error with what to do about it. A day may take several runs; each run writes at most 10 files and the job comes back to the same game until the day is done.

### Retention

Each game keeps its events for as long as you choose (7 to 3650 days, or forever), set on the game's Setup page (`PATCH /api/games/<game>` with `retention_days`). The daily `prune` job deletes the events of days before the cut-off; installs stay. Export a day to your bucket first if you want to keep it: the export runs the day after, long before any retention period.

### A new game key

A game's key is public, because it ships inside the game: anyone who copies it can send made-up events. If someone does, give the game a new key on its Setup page (`POST /api/games/<game>/key`).

1. Make the new key. The old one keeps working beside it, and both fill the same game.
2. Ship a build with the new key that lists the old one as a previous key (`previousKeys` in the TypeScript and Swift SDKs, `previous_keys` in Rust and Godot, `add_previous_key` in C++). Keep it listed in later builds. Without it, players of native games count as new installs and their opt-out is forgotten.
3. Once few players are left on older versions, turn the old key off (`DELETE /api/games/<game>/key/previous`). Within about 5 minutes, builds that use it are refused: their events are lost and they get no remote config. It can't be undone.

A game has one old key at a time. A new key doesn't keep anyone out for good, since it can be copied from the new build, and events already sent stay. Don't give out rewards or rank players by what clients send.

### Erasing an install

When a player asks for their data to be erased, ask them for their install id: show `installId()` where they can copy it (the TypeScript SDK; `installId()` in Swift, `install_id()` in Rust and C++, `Maywind.install_id()` in Godot). On the game's Setup page, Erase an install deletes that install's events, its first-seen record, its A/B assignments and its segment membership in that game (`POST /api/games/<game>/installs/<install>/erase`; it can't be undone). A very heavy install may need the call repeated: the answer's `more` says so. If the same install sends again it is counted as a new install. The audit log keeps the id's SHA-256, not the id. Events already exported to your bucket are yours to delete there.

## Alerts, reports and notifications

Alerts and reports tell people what happened without anyone opening the admin. Both send to **channels** (email, Slack, Discord or a signed webhook) that a member with access to every game sets up once under Settings. Background jobs do the checking and sending; if your host has no cron, see [Running jobs without cron](#running-jobs-without-cron).

### Alerts

An alert is a rule over one game's numbers. Anyone who can analyse the game (editors and higher) makes them on the game's Alerts page, or with the API (`/api/games/<id>/alerts`). A game has up to 50, of which up to 5 are checked every 5 minutes. Each alert has a rule and up to 3 channels, and shows its state (ok or firing) with what its last check saw, in words.

| Kind              | Fires when                                                                                                                                                                         | Checked                              |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `threshold`       | A metric is above or below a value: in the last full hour (`1h`, for metrics counted by the hour), yesterday (`24h`) or over the last 7 days                                       | `1h`: every 5 minutes; others: daily |
| `change`          | A metric moved by at least N% in its bad direction (either direction for a metric with no good side): yesterday against the day before, or the last 7 days against the 7 before    | Daily                                |
| `anomaly`         | Yesterday is more than N standard deviations (1 to 10, default 3) outside the mean of the 28 days before, in the metric's bad direction. Needs 14 of those 28 days to have a value | Daily                                |
| `quiet`           | The game sent no events for N hours (1 to 168)                                                                                                                                     | Every 5 minutes                      |
| `refusals`        | At least N batches were refused in the last hour (the ones the Setup page's Health card counts)                                                                                    | Every 5 minutes                      |
| `new_error`       | An error group was first seen yesterday                                                                                                                                            | Daily                                |
| `regressed_error` | A resolved error group came back in a later version                                                                                                                                | Daily                                |
| `experiment`      | A running experiment has an answer: winner, loser, no difference, a guardrail hurt or a broken split                                                                               | Daily                                |

Metric rules (`threshold`, `change`, `anomaly`) take any metric that is one number a period, such as `dau`, `d1` or `errors`, and optionally a saved segment; they read the same runners the charts do. Daily checks run from 01:00 UTC. The 5-minute checks share one job across every game, the longest unchecked first and as many as a tick's budget allows, so the more 5-minute alerts the deployment has, the longer each waits between checks. An `experiment` alert also receives the daily experiment review's "needs you" notice for its game.

**One notice, a reminder, back to normal.** The first check that fires tells the alert's channels. While it keeps firing it tells them again once a day ("Still firing"): a daily alert at its first check of each day, a 5-minute alert 24 hours after it last told them, and the first check that no longer fires says "Back to normal" once. A check that changes nothing sends nothing.

**Whose it is.** An alert is checked only while the member who set it up (or last edited it) can still analyse the game, and an alert set up with the admin token only while the deployment has one. Otherwise nothing is checked or sent and the alert says why: edit it to make it yours, or delete it. Alerts are set up while signed in (or with the admin token), not with an API token.

**Mute.** A muted alert is still checked (its state and last sentence stay current) and tells no one, for 1 to 168 hours (the admin's button mutes for 24; send 0 hours to the API to unmute). A firing hidden by a mute is not lost: the first check after the mute ends counts as a reminder. Nor is an end: an alert whose firing was told and that got better while muted says "Back to normal" at the first check after the mute. **Check now** shows what the rule sees at this moment and changes and sends nothing.

### Reports

A report is a message on a schedule: a game's headline figures against the period before, its findings, its running experiments' verdicts, and its new and regressed errors. Each section can be switched off, the figures can be narrowed to a saved segment, and the link can open a dashboard you choose. It is plain HTML (inline styles, no images or scripts, sparklines as text) with a plain-text version, so any mail client, Slack or a webhook shows it. The Reports page previews it in a sandboxed frame and has **Send now**.

- **Schedule.** Every day, week (on a weekday, 0 is Sunday) or month (on a day from 1 to 28), at an hour in UTC. A daily report covers yesterday, a weekly one the last 7 full days, a monthly one the last 30. The reports job runs every 5 minutes and sends a report once for each slot, the longest unsent first. A report that has been sent for a slot is not sent again, whether it went by schedule or with Send now.
- **Who it sends as.** A report sends what the member who set it up can see when it goes out, and editing a report makes it the editor's. If that member was removed or disabled, or can no longer analyse the game, nothing is sent and the report says why: edit it to make it yours, or delete it. Reports are set up while signed in (or with the admin token), not with an API token or a share link. Email goes from the From address in Settings.
- **Limits.** Up to 20 reports in a deployment, with up to 3 channels each. A **portfolio report** (made from the Portfolio page, by members with access to every game) has one line of figures for each game its maker sees, in name order, at most 10 games; it says how many more there are.

### Channels

A channel is a place notifications go. Members with access to every game add, test and delete them under Settings; a deployment has up to 20. Each channel keeps its last success and, after a failure, the error with what to do about it. One failing never stops the others getting the message.

| Kind      | Target                                                                                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `email`   | Up to 20 addresses separated by commas, each a plain `name@host` (no display names). Needs [Email Service](#email-service-setup) |
| `slack`   | An incoming webhook address, `https://hooks.slack.com/services/…`                                                                |
| `discord` | A webhook address, `https://discord.com/api/webhooks/…`                                                                          |
| `webhook` | Any public `https` address that takes a JSON POST, on port 443 or 8443                                                           |

**Address rules.** A target is at most 2000 characters. Web addresses must be `https` with no user name or password in them, and are checked again before every call. A `webhook` may not point to a local, private or reserved host (a name with no dot, `localhost`, `.local`, `.internal`, `.lan`, private, loopback and link-local IP addresses): Maywind does not post into the network it runs in. A call follows no redirect (a 3xx counts as a failure) and gives up after 10 seconds. Slack and Discord addresses are credentials, so the API lists only a web address's origin and never writes one into an error. Text that came from games (error messages, event names) is escaped for the channel's markup.

**Signed webhooks.** A webhook channel gets a secret when it is made, shown once in the reply. Each POST carries the message as JSON (`subject`, `text`, `url`, `event`, `game`, `data`, and `html` for reports; `event` is `alert.firing`, `alert.reminder`, `alert.resolved`, `experiment.needs_attention`, `report.sent` or `test`) and three headers: `x-maywind-event`, `x-maywind-timestamp: <unix seconds>`, and `x-maywind-signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>">`, keyed with the secret. Check the signature over the exact bytes received, before parsing them, and refuse a timestamp more than 5 minutes from your clock, so a captured request can't be sent to you again later:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

/** True when `signature` (the x-maywind-signature header) matches `timestamp` (x-maywind-timestamp) and `rawBody`,
 *  the request body exactly as received, and the timestamp is within 5 minutes of now. */
export function verify(secret: string, rawBody: string, timestamp: string | null, signature: string | null): boolean {
	if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
	const mac = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
	const expected = Buffer.from(`sha256=${mac}`);
	const given = Buffer.from(signature ?? "");
	return given.length === expected.length && timingSafeEqual(given, expected);
}
```

Slack and Discord channels are not signed: their secret address is the credential.

Channel names are labels shared across the deployment: anyone who sets up an alert or a report sees every channel's name and kind (never its target or secret) to choose from, so name channels for what they are, not with anything private.

### Email Service setup

Email goes out through [Cloudflare Email Service](https://developers.cloudflare.com/email-service/). The Worker's `EMAIL` binding ships commented out in `wrangler.jsonc`, because whether a deploy with it succeeds on an account that has not onboarded Email Service is still to be checked. So a new deployment has no email: Slack, Discord and webhooks work, and an email channel can't be made. To turn it on:

1. In the Cloudflare dashboard, open Email Service and onboard the domain mail will come from.
2. In `wrangler.jsonc`, uncomment this line, which sits above `triggers`. For the hosted environment, uncomment the same line under `env.hosted` (bindings aren't inherited).

   ```jsonc
   "send_email": [{ "name": "EMAIL" }],
   ```

3. Deploy again: `pnpm run deploy`.
4. Under Settings → Email, set **From** to an address on that domain (on a custom domain Settings suggests `maywind@<your domain>`), and press the test send to check it.

Every email, whether from an alert, a report or a test, goes from that From address. When Email Service refuses a send, the channel shows its error code with the fix:

| Code                          | Fix                                                                                                                                                            |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E_SENDER_NOT_VERIFIED`       | Onboard the From address's domain in Email Service, or set From to an address on a domain you have                                                             |
| `E_RECIPIENT_PLAN_RESTRICTED` | On the Workers Free plan Email Service sends only to **verified recipients**: verify each address under Email → Destination addresses, or move to Workers Paid |
| `E_RECIPIENT_NOT_ALLOWED`     | The binding restricts recipients: remove `allowed_destination_addresses` from it, or add the address                                                           |

Other errors are shown with Email Service's own message. celld has no Email Service: there, use Slack, Discord or a webhook.

### Status page

A public page about the deployment's own health, with nothing about any game: 90 days of uptime for each component, and incident notes. It lives at `/status/` (its data at `/status.json`) and is off until you switch it on in one of two ways:

- **Settings → Status page** makes it public on the admin's own address.
- **`STATUS_HOST`**, a variable in `wrangler.jsonc` (empty by default), names a hostname such as `status.example.com` on which the page is always public, whatever the setting says. Route that hostname to the Worker as well. The public demo's hostname never serves it. The `hosted` environment sets it to `status.maywind.app`, where the maywind.app deployment's page is public at `/status/`.

**Components.** Event collection (the key store read, and written about once an hour, so the heartbeat uses some 24 of Free's 1000 key-store writes a day), Remote config (a read of it), Admin and API (a `SELECT 1` on D1) and Background jobs (a write to the job table). Email and AI appear only when the Worker has that binding, and count as up while it does: nothing is sent and no model is called.

**How down is decided.** The status job records a check for each component every 5 minutes (the heartbeat). A component reads **up** when its latest check passed and is less than 15 minutes old, and **down** otherwise. A day's bar is the share of that day's 5-minute slots with a passed check, and a slot with no check counts as down once the component has been checked at all: when the cron stops the heartbeat stops and the page turns down, and a missing heartbeat is never read as up. Before a component's first check nothing is known of it. The checks run inside the Worker, so the page shows an outage as silence, not a cause. Each check is added to its component's count for the day, so the page reads one row per component and day (at most 540), and the answer (a 404 too) is kept a minute in Cloudflare's cache at each location: polling the page costs at most one database read a minute per location, and switching the page on or off shows elsewhere within a minute. Members with access to every game add, resolve and delete incident notes under Settings (up to 100; the page shows every open one and the resolved ones of the last 90 days).

### Running jobs without cron

On Cloudflare one cron trigger (`triggers` in `wrangler.jsonc`) runs the background jobs that are due every 5 minutes. On a host with no cron, or until `GET /api/jobs` shows the jobs running, call the runner yourself every 5 minutes with an API token of an owner (or of an admin with every game) that can write:

```bash
curl -fsS -X POST -H "Authorization: Bearer mw_…" https://your-maywind.example/api/jobs/run
```

The reply lists what ran (`{"ran":[]}` when nothing was due), and `{"job":"<name>"}` in the body runs one job now. Using this as well as the trigger is safe: a job never runs twice at once, or twice in one period. [doc/celld.md](doc/celld.md) has a crontab and a systemd timer that keep the token out of the process list.

The jobs: `status` (every 5 minutes), `alerts-fast` (every 5 minutes), `alerts-daily` (daily from 01:00 UTC), `segment-members` (daily from 02:00 UTC), `prune` (daily from 03:00 UTC: deletes audit entries over 400 days old, health counts over 90, status page days over 91, used or expired invites, expired API tokens, and share links 30 days after they expire or are revoked), `experiment-review` (daily from 04:00 UTC), `fx` (daily from 16:30 UTC: the ECB's rates, only while a [reporting currency](#reporting-currency) is set) and `reports` (every 5 minutes). `GET /api/jobs` shows each one's last run, last error and whether it is due; a failed run is recorded and tried again in the job's next period.

**The Free plan's limits.** A Workers invocation on the Free plan may make 50 D1 queries and 50 subrequests (here, deliveries to channels), two separate limits, and Workers Paid allows far more. A tick spends at most 45 of each; a job starts only while what is left covers its worst case, and one that doesn't fit stays due for the next tick. `status` and `alerts-fast` start first on every tick; the other five take turns, each tick starting with a different one, so none is starved and every due job starts within five ticks (25 minutes). The two jobs that work per game, `segment-members` and `experiment-review`, visit one game per run in id order and keep their place, so each covers at most 288 games a day; past that, the games last in id order wait for the next day. One game failing is recorded and the walk goes on. Alerts and reports are likewise limited per tick (a few of each, over a few channels each), so a deployment with many is served over several ticks: each goes out soon after it is due, not always on the tick that makes it due. The jobs don't yet use Paid's larger allowance, so the same budgets apply there.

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
| `src/segments.ts`                           | Segments: rules that pick players, checked and compiled to SQL with named values only, which narrow every metric; and custom funnels' checks                                   |
| `src/saved.ts`                              | Saved segments and funnels: checked, stored and read per game                                                                                                                  |
| `src/errors.ts`, `src/error-types.ts`       | Error groups' statuses (open, resolved, ignored, a note) and regressions, and the shapes the error routes answer with                                                          |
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
| `scripts/agent-eval.ts`                     | The agent eval that chose its default model: ten questions on real Workers AI models, scored on tools and grounded numbers ([doc/agent.md](doc/agent.md))                      |
| `src/demo.ts`                               | The demo game generator                                                                                                                                                        |
| `admin/`                                    | The admin app (Preact, hand-drawn SVG charts, no chart library). `admin/public/_headers` sets its content policy: scripts only from the deployment itself                      |
| `admin/src/explore.tsx`, `segments.tsx`     | The Explore page (any metric, any question, kept in the address) and the Segments page with its rule builder                                                                   |
| `admin/src/funnels.tsx`, `errors.tsx`       | The Funnels page, and the Errors page with its groups, stacks, statuses and notes                                                                                              |
| `sdk/maywind.ts`                            | The SDK. The build inlines `sdk/wire.ts`, so what ships is one file                                                                                                            |
| `migrations/`                               | D1 schema. `project_id` is on every per-game row and leads every index. Deployment-wide tables (`users`, `dashboard_templates`, ...) are named in `src/db.ts`                  |
| `content/`, `site/`, `scripts/site.ts`      | The maywind.app website: Markdown pages and facts in `content/`, built into `site/` with one layout and a link check (`pnpm run deploy:site`)                                  |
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

The other SDKs have their own tests beside them, checked against `sdk/contract.json` and run by their own CI jobs: `cargo test` in `sdk/rust`, `swift test` at the root, `godot --headless --path sdk/godot -s test/run.gd`, and `ctest` after a CMake build of `sdk/cpp` with `-DMAYWIND_TESTS=ON`. The Rust and Swift jobs hold `lib.rs` and `Maywind.swift` to 75% of lines and functions (neither toolchain measures branches on stable); GDScript has no coverage tool, so the Godot addon's coverage isn't measured.

`test/worker.ts` is the shared setup for the Worker's tests.

`pnpm run coverage` runs every test and enforces two minimums, on every commit to `main` and every pull request (`.github/workflows/test.yml`):

- Overall: 95% of lines, 85% of functions, 85% of branches.
- Hot paths, each file on its own: 75% of lines, functions and branches. The hot paths are the code every event and every chart goes through (the wire format, validation, the event endpoint, its rate limit, the game store, the router, the metric engine, the config every game downloads (`src/resolve.ts` decides what each install gets on `GET /v1/c`) and the SDK), and what runs every 5 minutes (the job runner, the channels' deliveries and the status page), listed in `hot-paths.c8.json`.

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
| CodeQL                                         | Security bugs in the code, on every commit to `main`, every pull request and weekly; findings go to GitHub's Security tab         | `.github/workflows/codeql.yml`                               |
| OpenSSF Scorecard                              | How the repository itself is kept; the score is [public](https://scorecard.dev/viewer/?uri=github.com/krzysztofradomski/maywind)  | `.github/workflows/scorecard.yml`                            |
| Dependabot                                     | Weekly pull requests for outdated dependencies                                                                                    | `.github/dependabot.yml`                                     |

A pre-commit hook (`.githooks/pre-commit`) runs `pnpm run lint` and `pnpm run typecheck` before each commit, and a
commit-msg hook (`.githooks/commit-msg`) refuses a title that is not
[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) (`fix(api): ...`, `feat!: ...`). `pnpm install`
switches both on in a fresh clone; `git commit --no-verify` skips them once.

Each rule that is switched off, and each place a rule is silenced in the code, says why next to it.

### Dependencies

Installed with pnpm, with these rules in `pnpm-workspace.yaml`: a release is not used until it is a day old, a version with weaker publisher verification than an earlier one is refused, dependencies of dependencies must come from the registry, and only `esbuild` and `workerd` may run player scripts.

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
	"sdk": "ts/1.0.0",
	"events": [
		{
			"type": "progress",
			"name": "level-1",
			"status": "complete",
			"value": 1200,
			"fields": { "hero": "mage" },
			"n": 0,
			"ts": 1796255148036
		},
		{ "type": "business", "name": "coin_pack", "value": 1.99, "currency": "USD", "n": 1, "ts": 1796255149036 },
		{
			"type": "error",
			"name": "Boss fight crashed",
			"status": "critical",
			"detail": "at spawn (game.js:1:2)",
			"n": 2,
			"ts": 1796255150036
		}
	]
}
```

`platform` is the OS (`ios`, `android`, `windows`, `macos`, `linux`, `tvos`, `visionos` or `other`) and `runtime` is `browser` or `app`; the SDKs detect both.

Types: `session_start`, `session_end`, `progress`, `design`, `business`, `resource`, `ad`, `error`, `perf` (a measurement: `name` such as `lcp` or `fps`, and a `value`). Up to 100 events per batch, and the SDKs keep a batch to 60,000 bytes of JSON (a browser refuses a keepalive request over 64 KiB); timestamps up to 30 days old are accepted. Any invalid event rejects the whole batch with `400`, so the SDK checks names before queueing. Each event may carry:

- `n`, its number within its session: 0 for the first event of a session, then up by 1 for each event (a non-negative safe integer). The Worker stores an event with the same install, session and `n` once, so a batch resent after a lost response adds nothing. Every process, tab and window has its own session, so two of them never collide. Events without `n` are always stored.
- `fields`, up to 16 named values (names follow the event-name rule; a value is text, a finite number or true/false). Text is cut to 100 characters.
- `detail`, on an `error` only: a stack trace as text, up to 4000 characters. The Worker groups errors by a fingerprint of the message and the first frame of the game's own code.

A batch may carry `sdk`, which SDK and version sent it, such as `ts/1.0.0`, `rust/0.3.0`, `swift/1.0.0`, `godot/0.1.0` or `cpp/0.3.0`. A malformed value is ignored.

**The key goes in the address too.** `POST /v1/e?k=<key>` looks the key up and rate-limits it before the body is read. A request with `?k=` may be up to 4 MiB (4,194,304 bytes); one without it (builds from before `?k=`) may be up to 64 KiB (65,536 bytes), the limit those builds were made for, because its key is only known after the body is read. Every SDK now sends `?k=`. If both are sent, they must match. The remote config request is `GET /v1/c?k=<key>&i=<install>&p=<platform>&r=<runtime>&v=<version>`: the key, the install id, the platform, the runtime and the game's version, URL-encoded, in this order.

**Upgrade the Worker first.** Deploy this version of the Worker (`pnpm run deploy` applies its migrations) before you ship a game built with the new SDKs. An older Worker doesn't know their event numbers, fields, error detail or SDK id.

### Integration health

The Setup page has a Health card for each game, closed until you open it. While it is open and the tab is visible it refreshes every 5 seconds; closed or hidden, it asks for nothing. It shows:

- **A checklist** of what has arrived and when it was last seen: events, sessions, progress, purchases, errors, and the SDK and version.
- **Turned away, last 7 days.** Every batch Maywind refused, counted by reason, with the day of the latest one, a sentence on how to fix it and a cleaned sample of what was sent. Refusals that belong to no game, such as an unknown key, are not shown. A burst of "rate limited" is written at most once a minute.
- **SDK versions.** Which SDKs and versions sent batches, how many and when last, and a note when one is older than the newest this deployment knows. Keep your Maywind up to date to hear of newer ones; games never ask.
- **Event inspector.** The last events as they arrived: time, type, name, status, value, fields, detail, platform and version.

The counts are kept per day and per reason. The public demo game is left as it was loaded.

**What it costs in writes.** Each accepted batch upserts two health rows (`ok`, and its SDK id). Each event writes two index entries beyond those it had before: the unique index on install, session and event number that stores a resent event once, and the index on type and time, which the checklist reads to find when each type last arrived without scanning the game's events.

### Known limits

- Two tabs of one game share one saved queue, and each overwrites the other's copy of it, so an event one tab queued but had not yet sent can be lost.
- A game runs at most 10 A/B tests at once.
- Unless a [reporting currency](#reporting-currency) is set, revenue is summed per currency and dashboards show your most used one. With one, purchases in a currency the ECB doesn't publish are left out, and the chart's note names them. Some revenue stays unconverted even then: the revenue ranking of a breakdown by event field, and a segment's "spent" rule. An A/B test's revenue converts with one; without one it counts only the game's main currency (its most frequent purchase currency over the last 120 days, the one the A/B tests page shows), never adding currencies.
- The bucket export needs Workers Paid beyond small games: Workers Free allows 10 ms of CPU per invocation, and gzipping a page of 10,000 events can exceed it. The download in the browser works on Free.
- Events that arrive for a day after its export ran are not exported (a phone that was offline sends them late). The Data page's download covers them.
- A day whose export failed is tried again by the next day's run, before that day, for up to 7 days. After that it is given up: the last run in Settings > Data names the day, and the Data page's download covers it.
- A paging cursor (a download's, or the export's) can skip an event if the erasure of an install removed the deployment's very newest events between two pages and new events then reused their row numbers.
- A game has up to 50 alerts, 5 of them checked every 5 minutes; a deployment has up to 20 reports and 20 channels, and an alert or report sends to at most 3 channels. A portfolio report shows 10 games.
- On the Workers Free plan the background jobs spend at most 45 D1 queries and 45 deliveries a tick, so the per-game jobs cover at most 288 games a day each; see [Running jobs without cron](#running-jobs-without-cron).
- The status page's checks run inside the Worker, so it can't report a Worker that is down except as missing heartbeats.
- A/B results compare each variant with the first by the method in [Experiments](#experiments) and need at least 30 players per group.

## Licence

[FSL-1.1-MIT](LICENSE), the Functional Source License: Maywind is source-available. You may use, change and self-host it, commercially too, for your own games and studio. You may not offer it as a competing product or hosted service. Each release becomes MIT-licensed two years after it is published.
