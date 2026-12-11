---

title: Sub-processors
description: Which services handle data for a Maywind deployment. When you self-host, only Cloudflare does, and only in your own account.
section: Trust
order: 4
---

## When you self-host

Maywind has no servers of its own in the path. The services that handle your game's data are Cloudflare's, in your
account:

| Service                  | What for                          | When                      |
| ------------------------ | --------------------------------- | ------------------------- |
| Cloudflare Workers       | Runs Maywind                      | Always                    |
| Cloudflare D1            | Stores events, config and members | Always                    |
| Cloudflare KV            | Keys and the live remote config   | Always                    |
| Cloudflare Workers AI    | The agent in the admin            | If the `ai` binding is on |
| Cloudflare Email Service | Email for alerts and reports      | If you turn it on         |
| Cloudflare R2            | The daily export                  | If you choose R2          |

Other places data goes only if you set them up. Each one is your own choice and your own agreement:

- A bucket you name for the daily export (Amazon S3, Google Cloud Storage and others).
- Slack, Discord and webhook addresses that alerts and reports send to.
- A model provider you name for the agent (`AI_BASE_URL`), in place of Workers AI: the questions and the numbers it reads.

For the reporting currency, Maywind downloads the European Central Bank's public rate files. Those requests send nothing
about your games or players.

## For the hosted offering

Plans: {{fact:hosted_plans}}. Cloudflare would be the infrastructure provider. Any other sub-processor would be listed
here before it handled customer data.

## The website

maywind.app is served by Cloudflare as static files. It sets no cookies, runs no analytics and loads nothing from third
parties.

More: [GDPR](/trust/gdpr/) and [security](/security/).
