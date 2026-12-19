---

title: Deploy to Cloudflare
description: Deploy Maywind with one click, or by hand with Wrangler, and choose your own hostnames for events and the admin.
section: Self-hosting
order: 1
---

## One click

Use the [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/krzysztofradomski/maywind)
button. Cloudflare copies the repository, creates the D1 database and the KV namespace, asks for an `ADMIN_TOKEN` and
deploys.

`ADMIN_TOKEN` is your admin password. Make it long and random, for example the output of `openssl rand -hex 24`.

Then open the Worker's address, sign in, and either add a game or load the demo game. Next, the [Quickstart](/docs/quickstart/).

The button needs the repository to be public.

## By hand

You need Node 24 or newer and [pnpm](https://pnpm.io) 12.

1. Log in:

   ```bash
   pnpm exec wrangler login
   ```

2. Create the database and the key store, and paste their ids into `wrangler.jsonc`:

   ```bash
   pnpm exec wrangler d1 create maywind
   pnpm exec wrangler kv namespace create maywind
   ```

3. Set your admin password:

   ```bash
   pnpm exec wrangler secret put ADMIN_TOKEN
   ```

4. Deploy. This builds, applies migrations and deploys:

   ```bash
   pnpm run deploy
   ```

## Your own hostnames

Optional. In `wrangler.jsonc`, uncomment `routes` and use your own hostnames, for example `in.example.com` for events and
`maywind.example.com` for the admin. Both can point at the same Worker.

Set `INGEST_URL` to the address games should send events to. The Setup page puts it in the SDK snippet. Left empty, the snippet
uses the address the admin is opened on.

**The event address is permanent.** Every game you ship sends to it. Keep `analytics`, `telemetry` and `track` out of the
hostname, because ad blockers drop requests that contain them.

## Check it

- Sign in. The first sign-in runs one PBKDF2 derivation, about 10 ms of CPU, so on the Workers Free plan check that it succeeds.
- Add a game, send an event, and watch the Setup page's Health card.
- `GET /api/jobs` shows each background job's last run. They run from a cron trigger every 5 minutes. See
  [Bindings and settings](/docs/self-hosting/settings/).

## Make it secure

Before you invite anyone or ship a game, go through the [security checklist](/docs/self-hosting/security-checklist/).

## A public demo

Set the `DEMO_HOST` variable to a hostname, and route that hostname to the Worker. Anyone who opens it sees the admin as a
demo, without signing in: the Overview, the Live page and the built-in dashboards for a made-up game, with a note that the data
is made up.

The demo never reads the database. Its data is canned: at build time a script generates the demo game into an in-memory SQLite
database on the build machine, asks the Worker's own API every question the demo's screens ask, and saves the answers as static
files. The public demo answers only `GET /api/me` and `GET /api/openapi.json`, and refuses everything else.

The demo game's key, `pk_demo`, is public, so anyone who can reach a deployment can send events into it. Set
`DEMO_READ_ONLY` to `true` to refuse those events. Loading the demo and "Send demo players" in the admin still work. Leave it
empty for local use, where the SDK example page sends to the demo game.

## Run it locally

```bash
pnpm install
pnpm run dev
```

`pnpm run dev` builds the admin, applies migrations, starts the Worker and loads the demo game, "Paper Kites": 90 days of
installs, purchases, errors and an A/B test. It needs no Cloudflare login, so the agent cannot answer there. `pnpm run dev -- --ai`
connects it to your account.

|                  |                                                       |
| ---------------- | ----------------------------------------------------- |
| Admin            | http://localhost:8787 (token `dev`, from `.dev.vars`) |
| Events           | http://localhost:8787/v1/e                            |
| SDK example game | http://localhost:8787/example/                        |
