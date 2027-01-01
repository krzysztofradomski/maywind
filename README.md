# Maywind

Game analytics you run yourself, with remote config and A/B tests. Built for indie games on the web, itch.io, iOS and Android (Capacitor) and desktop (Electron/Steam), and for native games through SDKs for Rust, Swift, Godot and C++.

**[Try the live demo](https://demo.maywind.app)**: a made-up game with made-up players, no sign-up.

[![Maywind's overview of the demo game: players are up 78%, day 1 retention rose, and level 6 is where players stop.](site/shots/overview.webp)](https://demo.maywind.app)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/krzysztofradomski/maywind)

- **Admin app.** An overview that says in plain words what changed, nine default dashboards, a live view, an Explore page for any question, and custom dashboards you build from 68 metrics. Segments, custom funnels, error groups, one player's session step by step, read-only share links and a portfolio of every game are all in it.
- **Remote config and A/B tests.** Change a number in the admin and players get it on their next launch, with no new build.
- **MCP server.** Claude, ChatGPT, Cursor and other agents can answer "where do players quit?" and tune the config.
- **SDK.** One TypeScript file, no dependencies, about 8 KB compressed.

It is one Cloudflare Worker with a D1 (SQLite) database. One deployment serves every game you make.

**Privacy.** Each install gets a random id that is not tied to a device or a person. Maywind stores no IP addresses and no user agents. It stores a two-letter country code that Cloudflare derives at the edge and, for web games, the site a player first came from. Workers invocation logs and traces are off, because they record request metadata. Players can opt out from inside your game.

Error text is cleaned of URL query strings, credentials and home-folder names before it is stored, though cleaning finds paths and URLs, not names: [what it covers and what it doesn't](https://maywind.app/docs/errors-and-stacks/).

## Use the SDK

The TypeScript SDK in short. Its full docs, and what every SDK shares, are in [sdk/README.md](sdk/README.md).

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

In a browser the SDK also reports uncaught errors, load times and frame rate by itself, queues events while offline, and drops an event the server would refuse, with a warning in the console. An `init` without an `endpoint` sends nothing, which is handy for test builds.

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

Then read the [security checklist](https://maywind.app/docs/self-hosting/security-checklist/), and [limits and costs](https://maywind.app/docs/self-hosting/limits/) for what the Free plan carries. When you update, deploy the Worker before you ship a game built with a newer SDK.

## Run it on your own machines (celld)

[celld](https://github.com/denoland/celld) runs Cloudflare Workers applications on machines you run, with the data in your own S3, R2, Google Cloud Storage or Azure bucket. Maywind runs on it from the same `wrangler.jsonc`. Try it locally with:

```bash
pnpm run dev:celld
```

[doc/celld.md](doc/celld.md) has the rest: deploying to your nodes, the proxy in front, the differences from Cloudflare, and what is and isn't tested.

## Ask your agent

The MCP server is at `/mcp`, behind an API token from the admin's Tokens page. Its tools follow the same roles and game limits as the admin:

```bash
claude mcp add --transport http maywind https://your-maywind.example/mcp --header "Authorization: Bearer mw_…"
```

The admin has a chat of its own too (⌘J), which answers from the game's numbers and proposes config changes for you to apply. It runs on your deployment's Workers AI, or on an OpenAI-compatible provider you name: [doc/agent.md](doc/agent.md).

## Documentation

Everything else is at [maywind.app/docs](https://maywind.app/docs/). Its reference pages are built from this repository's code, and the others from [content/](content/).

| To…                                 | Read                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Start, and decide what to send      | [Quickstart](https://maywind.app/docs/quickstart/), [Plan your events](https://maywind.app/docs/plan-events/), [Event reference](https://maywind.app/docs/events/) |
| Read the numbers                    | [Dashboards, segments, funnels, retention, errors and sharing](https://maywind.app/docs/analysis/), [every metric](https://maywind.app/docs/metrics/)              |
| Tune a live game                    | [Remote config, rules and A/B tests](https://maywind.app/docs/live-ops/)                                                                                           |
| Hear about changes                  | [Alerts, reports and channels](https://maywind.app/docs/notifications/)                                                                                            |
| Use an AI agent                     | [The chat and the MCP server](https://maywind.app/docs/ai/)                                                                                                        |
| Get your data out, or erase it      | [Raw events, exports, retention and erasure](https://maywind.app/docs/data/)                                                                                       |
| Give people access, or call the API | [Members and roles](https://maywind.app/docs/members/), [tokens](https://maywind.app/docs/api-authentication/), [REST API](https://maywind.app/docs/api/)          |
| Run it yourself                     | [Deploy, settings, upgrading, status page and limits](https://maywind.app/docs/self-hosting/)                                                                      |
| Change the code                     | [How it is built](doc/development.md), [CONTRIBUTING.md](CONTRIBUTING.md)                                                                                          |

What changed and when is in [CHANGELOG.md](CHANGELOG.md), and the words Maywind uses are in [GLOSSARY.md](GLOSSARY.md).

## Licence

[FSL-1.1-MIT](LICENSE), the Functional Source License: Maywind is source-available. You may use, change and self-host it, commercially too, for your own games and studio. You may not offer it as a competing product or hosted service. Each release becomes MIT-licensed two years after it is published.
