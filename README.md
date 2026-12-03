# Maywind

Game analytics you run yourself. Built for indie games on the web, itch.io, iOS and Android (Capacitor) and desktop (Electron/Steam).

- **Ingest Worker** takes batched events from games at `POST /v1/e`.
- **Dashboard Worker** shows daily and monthly active installs, sessions and their length, D1/D7 retention, a progression funnel, top custom events and top errors per project.
- **MCP server** at `/mcp` on the dashboard Worker, so Claude, ChatGPT, Cursor or any MCP client can answer "how is my game doing?" and add Maywind to a new game.
- **SDK** is one TypeScript file with no dependencies (about 5 KB, 2 KB gzipped).

Everything runs on Cloudflare Workers with D1 (SQLite). One deployment serves any number of games.

**Privacy.** Each install gets a random id that is not tied to a device or a person. Maywind stores no IP addresses and no user agents, and Workers invocation logs and traces are off for the ingest Worker. Players can opt out from inside your game.

## Use the SDK

```ts
import * as maywind from "./maywind.js"; // build with `npm run build`, file is sdk/dist/maywind.js

maywind.init({
  key: "pk_...",                     // your project key (public, it ships in the game)
  version: "1.0.0",                  // your game version
  endpoint: "https://in.example.com" // your ingest address; defaults to https://in.maywind.app
  // platform: "steam",              // web/ios/android are detected; pass "steam" from Electron builds
});

maywind.progress("level-3", "start");
maywind.progress("level-3", "complete"); // or "fail"
maywind.design("shop:buy", 50);         // custom event, optional number
maywind.error("Boss fight crashed");
maywind.optOut(true);                   // stops sending and deletes queued events; remembered
```

Sessions start on `init` and after the game has been in the background for more than 5 minutes. Events are queued in `localStorage`, sent every 10 seconds and when the page is hidden or closed, and kept for retry while offline (up to 500 events).

**Choose the ingest address once.** Every shipped build sends to it, so it is permanent. Avoid `analytics`, `telemetry` or `track` in the hostname or path: ad blockers drop requests that contain them.

## Ask your agent

The MCP server has five tools, one per job:

| Tool | The question it answers |
|---|---|
| `get_game_report` | How is my game doing? Where do players quit? Did the new version help? (filter by platform or version) |
| `search_errors` | What's crashing, and is it fixed in the latest version? |
| `get_event_breakdown` | How often does a custom event happen, per day, version or platform? |
| `list_games` | Which games are there, and what are their ids? |
| `set_up_game` | Add Maywind to a new game: creates it and returns the key and the code to paste. Safe to retry with the same `idempotency_key`. |

Connect Claude Code to the local stack:

```bash
claude mcp add --transport http maywind http://localhost:8788/mcp --header "Authorization: Bearer dev"
```

For a deployed dashboard, use its address and your `ADMIN_TOKEN`. The server is stateless JSON over Streamable HTTP (protocol versions 2025-03-26 to 2025-11-25) with no dependencies. Tool errors explain how to fix the call, and every tool description says what it is *not* for, so agents pick the right one.

## Run it locally

Needs Node 24 or newer.

```bash
npm install
npm test
npm run dev
```

`npm run dev` applies migrations, seeds a `demo` project with three weeks of sample players, and starts:

| | |
|---|---|
| Ingest | http://localhost:8787/v1/e |
| Dashboard | http://localhost:8788 (any username, password `dev` from `.dev.vars`) |
| SDK example game | http://localhost:8789 |

Click around the example game, then open the dashboard's `Demo Game` page.

## Deploy to your own Cloudflare account

1. Log in: `npx wrangler login`.
2. Create the database and key store, then paste their ids into **both** `wrangler.ingest.jsonc` and `wrangler.dashboard.jsonc`:

   ```bash
   npx wrangler d1 create maywind
   npx wrangler kv namespace create maywind-keys
   ```

3. Set your hostnames: uncomment `routes` in each config and put in a domain on your Cloudflare account (for example `in.example.com` and `dash.example.com`). Without routes the Workers run on `*.workers.dev`. Set `INGEST_URL` in `wrangler.dashboard.jsonc` to your ingest address; `set_up_game` puts it in the code it hands out.
4. Apply the schema: `npx wrangler d1 migrations apply maywind --remote -c wrangler.ingest.jsonc`
5. Deploy both Workers:

   ```bash
   npx wrangler deploy -c wrangler.ingest.jsonc
   npx wrangler deploy -c wrangler.dashboard.jsonc
   ```

6. Set the dashboard password: `npx wrangler secret put ADMIN_TOKEN -c wrangler.dashboard.jsonc`
7. Create a project and its key: `npm run create-project -- "My Game" --remote`
8. Put the key and your ingest address in `maywind.init` and ship.

The rate limit is per project key, 1000 requests per 10 seconds (`ratelimits` in `wrangler.ingest.jsonc`).

## How it is built

| File | What it does |
|---|---|
| `src/ingest.ts` | Reads at most 64 KB, validates, rate-limits per key, looks the key up in KV, writes rows to D1 |
| `src/validate.ts` | The event schema: what is accepted and stored |
| `src/db.ts` | `projectQuery`, the only way the dashboard reads events. Queries see a view already filtered to one project and may not name the real tables |
| `src/report.ts` | Report queries shared by the dashboard and MCP |
| `src/dashboard.ts` | Server-rendered report pages (Basic auth) and the `/mcp` route (Bearer auth) |
| `src/mcp.ts` | The MCP server: tool definitions, argument checks, protocol |
| `sdk/maywind.ts` | The SDK |
| `migrations/` | D1 schema. `project_id` is on every row and leads every index |
| `scripts/` | `create-project` and the local `dev` stack |
| `site/`, `wrangler.site.jsonc` | The maywind.app landing page (`npm run deploy:site`) |

### Event payload

```json
{
  "key": "pk_...",
  "install": "9fb1a80c728f529fbe14c077520877d0",
  "session": "3c0e9d1f2a7b4c58b6e1d0a9f8e7c6b5",
  "platform": "web",
  "version": "1.0.0",
  "events": [
    { "type": "progress", "name": "level-1", "status": "complete", "ts": 1796255148036 },
    { "type": "design", "name": "shop:buy", "value": 50, "ts": 1796255149036 }
  ]
}
```

Types: `session_start`, `session_end`, `progress` (needs `name` and `status`), `design` (needs `name`), `error` (`name` is the message). Up to 100 events per batch; timestamps up to 30 days old are accepted. Any invalid event rejects the whole batch with `400`, so the SDK checks names before queueing.

### Known limits

- A batch that was stored but whose response was lost is stored twice on retry. Add event ids with a unique index if that matters.
- Retention scans a project's full history to find each install's first day. Add a first-seen table when that gets slow.
- Days are UTC.
- MCP access uses the single admin token, which can read every game and create new ones. Per-user tokens or OAuth come with accounts.

## Licence

Not chosen yet.
