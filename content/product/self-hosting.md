---

title: Self-hosting
description: Run Maywind in your own Cloudflare account in one click, or on servers you run with celld. Either way the data stays yours. Source-available under FSL-1.1-MIT.
section: Product
order: 5
---

You run Maywind yourself, in one of two places, and your games' data stays there. One deployment serves every game you
make, and both places run the same code from the same config.

## Two ways to run it

|                     | Your Cloudflare account                                | Your own servers, with celld                                                  |
| ------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------- |
| Setup               | One click                                              | Nodes, a bucket and a TLS proxy you run                                       |
| Where the data is   | D1 and KV in your Cloudflare account                   | SQLite on your nodes, replicated to your S3, R2, Google Cloud or Azure bucket |
| What you pay        | Cloudflare, for what you use; see [pricing](/pricing/) | Your machines and your bucket                                                 |
| HTTPS and hostnames | Cloudflare                                             | Your proxy                                                                    |
| AI agent            | Yes, on Workers AI or a provider you name              | With a provider you name (OpenAI-compatible): celld has no Workers AI         |
| Email alerts        | Yes, through Email Service                             | No: alerts and reports go to Slack, Discord or webhooks                       |
| Maturity            | Cloudflare's own platform                              | celld is a beta, and a fleet of several nodes is not tested yet               |

### In your Cloudflare account

The **Deploy to Cloudflare** button copies the code to your GitHub account and creates the Worker, its D1 database and its
key store. You choose an admin password and you're done. Or deploy by hand with Wrangler. See
[Deploy](/docs/self-hosting/deploy/).

### On your own servers, with celld

[celld](https://github.com/denoland/celld), Deno's open-source runtime for Workers apps, runs the same Worker on machines
you run. Each database lives as SQLite on one node and is copied to your own bucket, so a node can be replaced. You bring
the bucket, the machines (two or more nodes make writes faster) and a proxy in front for HTTPS, your hostnames and the
caller's country. `pnpm run deploy:celld` turns the same `wrangler.jsonc` into celld's config and deploys it. Try it on
your laptop first with `pnpm run dev:celld`. See [celld](/docs/self-hosting/celld/) for every step and every difference.

## What you get either way

- **Every feature, free.** The licence allows you to use, change and self-host Maywind, commercially too, for your own
  games and studio. There are no feature tiers. See [pricing](/pricing/).
- **One Worker.** D1, KV and Workers features. No other service is needed.
- **Members, roles and an audit log.** Four roles, contained access, invite links, and a log of every change.
- **A status page.** Each deployment can publish 90 days of uptime for its own parts and your incident notes.
- **No cron needed.** Call the job runner every 5 minutes if your host has none.

## The licence

Maywind is **source-available**, under the Functional Source License (FSL-1.1-MIT). You may not offer it as a competing
product or hosted service. Each release becomes MIT-licensed two years after it is published. The Functional Source
License is not an OSI-approved licence. Read the [LICENSE]({{fact:repository}}/blob/main/LICENSE).

## Keep reading

- [Self-hosting docs](/docs/self-hosting/) and the [quickstart](/docs/quickstart/)
- [Pricing](/pricing/): what Cloudflare charges, from a game jam entry to a breakout hit
- [Security](/security/)
