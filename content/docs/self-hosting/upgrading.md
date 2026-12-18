---

title: Upgrading
description: Move a Maywind deployment to a newer version: deploy the Worker first, let migrations run, then ship games with new SDKs.
section: Self-hosting
order: 3
---

Upgrading is deploying again. The Worker, the admin app and the database migrations ship together.

## Steps

1. **Read the changelog.** Every change that someone running Maywind or sending it events would notice has a line in the
   [changelog](/changelog/), under its month.
2. **Get the new code.** If you used the Deploy to Cloudflare button, you have your own copy of the repository. Pull the new
   commits from the Maywind repository into it. If you work from a clone, `git pull`.
3. **Deploy.** This builds, applies the new migrations to D1, and deploys:

   ```bash
   pnpm run deploy
   ```

4. **Check.** Sign in, open a game's Setup page, and look at the Health card. `GET /api/jobs` should show the jobs running.
5. **Then ship games** built with newer SDKs.

## Worker first, then games

Deploy the Worker before you ship a game built with a newer SDK. An older Worker does not know a newer SDK's event numbers,
fields, error detail or SDK id.

The other way round is safe. The event address, `/v1/e`, and the config address, `/v1/c`, do not change in a breaking way. A
breaking change would come as `/v2/…`. Games you shipped last year keep sending to the Worker you deploy today, and a test
checks that a deployment from before accounts existed keeps working after the newer migrations.

The TypeScript SDK on the Setup page is the one your deployment serves. The Health card notes when a game sends an
older SDK, of any kind, than your deployment knows.

## On celld

Run the same `pnpm run deploy:celld` command for every later update, with the same `ADMIN_TOKEN` unless you mean to sign everyone
out. Running nodes pick up the new version in place. The code is deployed before the schema changes, so the new code can meet
the old schema for a moment. See [celld](/docs/self-hosting/celld/).

## What to watch

- **Sessions.** Changing `ADMIN_TOKEN` signs every member out.
- **Bindings.** If you add a binding such as `EMAIL` or `EXPORTS`, uncomment it in `wrangler.jsonc` and deploy again. For the
  hosted environment, bindings are not inherited.
- **Your edits.** Keep changes to `wrangler.jsonc` small. The ids of your database and key store live there.
