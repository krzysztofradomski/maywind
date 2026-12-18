---

title: Bindings and settings
description: Every binding, variable, secret and trigger in wrangler.jsonc, the Settings page, and how to run the background jobs where there is no cron.
section: Self-hosting
order: 2
---

Maywind is configured in two places: `wrangler.jsonc`, which gives the Worker its bindings and variables, and the **Settings**
page of the admin.

## Bindings

| Binding                                                                                | What it is for                                                                                                                                                                             | Needed             |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| `DB`                                                                                   | The D1 database: events, installs, config, members. Migrations are in `migrations/`                                                                                                        | Yes                |
| `KEYS`                                                                                 | The KV namespace: each game's key and its live remote config                                                                                                                               | Yes                |
| `ASSETS`                                                                               | The admin app and the SDK file, served as static assets                                                                                                                                    | Yes                |
| `LIMITER`, `SOURCE_LIMITER`, `LOGIN_LIMITER`, `LOGIN_ACCOUNT_LIMITER`, `SHARE_LIMITER` | Rate limits: 5000 requests per 10 seconds per game key, 250 of them from one address, 10 sign-in tries a minute per address and 30 per email, 300 share-link requests a minute per address | Yes, on Cloudflare |
| `AI`                                                                                   | Workers AI, for the [agent](/docs/ai/agent/)                                                                                                                                               | Optional           |
| `EMAIL`                                                                                | Cloudflare Email Service, for email [channels](/docs/notifications/channels/). Commented out by default                                                                                    | Optional           |
| `EXPORTS`                                                                              | An R2 bucket for the daily [export](/docs/data/exports/). Commented out by default                                                                                                         | Optional           |

## Secrets

| Secret             | What it is                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| `ADMIN_TOKEN`      | Required. The break-glass owner. Sessions are signed with it, so changing it signs everyone out       |
| `AI_API_KEY`       | The key of the provider in `AI_BASE_URL`. Not needed for Workers AI, or for a model that takes no key |
| `EXPORT_S3_KEY_ID` | The access key id for an S3-compatible export bucket                                                  |
| `EXPORT_S3_SECRET` | Its secret                                                                                            |

Set one with `pnpm exec wrangler secret put NAME`. API tokens keep working without `ADMIN_TOKEN`. Sessions need it.

## Variables

| Variable             | What it does                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `INGEST_URL`         | The address put into the SDK snippet. Empty uses the address the admin is opened on                     |
| `DEMO_HOST`          | A hostname on which the admin opens as a demo, from canned data. Empty: no public demo                  |
| `DEMO_READ_ONLY`     | `true` stops the demo game taking events from outside                                                   |
| `STATUS_HOST`        | A hostname on which the [status page](/docs/self-hosting/status-page/) is always public                 |
| `AI_MODEL`           | The Workers AI model for the agent. Empty uses the default, chosen by an eval                           |
| `AI_BASE_URL`        | An OpenAI-compatible API for the agent instead of Workers AI, with its key in the secret `AI_API_KEY`   |
| `ACCESS_TEAM_DOMAIN` | Your Cloudflare Access team domain, for [sign-in through Access](/docs/self-hosting/cloudflare-access/) |
| `ACCESS_AUD`         | The Access application's audience tag. With both set, members sign in through Access only               |

## Triggers

`triggers` holds one cron entry, `*/5 * * * *`. Every 5 minutes the Worker runs the background jobs that are due.

## The Settings page

Owners and admins with access to every game use it.

- **Reporting currency.** See [Reporting currency](/docs/data/currency/).
- **Email.** The From address and a test send. See [Channels and email setup](/docs/notifications/channels/).
- **Channels.** Email, Slack, Discord and webhooks.
- **Data.** The daily bucket export. See [Exports](/docs/data/exports/).
- **AI.** The model, today's use and the daily limits. See [Costs](/docs/ai/costs/).
- **Status page.** The toggle, and incident notes. See [Status page](/docs/self-hosting/status-page/).

## Background jobs

On Cloudflare, one cron trigger runs the jobs that are due, every 5 minutes. `GET /api/jobs` shows each one's last run, last
error and whether it is due. A failed run is recorded and tried again in the job's next period.

| Job                 | Runs                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `status`            | Every 5 minutes: the heartbeat for the status page                                                                        |
| `alerts-fast`       | Every 5 minutes: alerts checked every 5 minutes                                                                           |
| `reports`           | Every 5 minutes: scheduled reports that are due                                                                           |
| `alerts-daily`      | Daily from 01:00 UTC                                                                                                      |
| `export`            | Daily at 02:00 UTC: the bucket export                                                                                     |
| `segment-members`   | Daily from 02:00 UTC: which installs are in each segment                                                                  |
| `prune`             | Daily from 03:00 UTC: deletes old events, audit entries, health counts, status days and expired links, invites and tokens |
| `experiment-review` | Daily from 04:00 UTC: the [automatic actions](/docs/live-ops/automatic-actions/)                                          |
| `fx`                | Daily from 16:30 UTC: the ECB's rates, only while a reporting currency is set                                             |

## Running jobs without cron

On a host with no cron, or until `GET /api/jobs` shows the jobs running, call the runner yourself every 5 minutes. Use an API
token of an owner, or of an admin with every game, that can write:

```bash
curl -fsS -X POST -H "Authorization: Bearer mw_…" https://your-maywind.example/api/jobs/run
```

The reply lists what ran (`{"ran":[]}` when nothing was due). `{"job":"<name>"}` in the body runs one job now. Using this as well
as the trigger is safe: a job never runs twice at once, or twice in one period.

Call on the 5-minute boundaries, not every 5 minutes from whenever the scheduler started. The status page counts each 5-minute
slot of the clock, and a slot with no call reads as down. The [celld](/docs/self-hosting/celld/#background-jobs) page has a crontab
and a systemd timer that keep the token out of the process list.

### What a tick may spend

A Workers invocation on the Free plan may make 50 D1 queries and 50 subrequests, which here means deliveries to channels. A tick
spends at most 45 of each. A job starts only while what is left covers its worst case, and one that does not fit stays due for
the next tick.

`status` and `alerts-fast` start first on every tick. The other jobs take turns, so every due job starts within five ticks
(25 minutes). The two jobs that work per game, `segment-members` and `experiment-review`, visit one game per run in id order, so
each covers at most 288 games a day. Alerts and reports are limited per tick too, so a deployment with many is served over
several ticks.

The jobs do not yet use Workers Paid's larger allowance, so the same budgets apply there.
