---

title: Self-hosting
description: Maywind is one Cloudflare Worker with D1 and KV, deployed to your own account in one click. Source-available under FSL-1.1-MIT.
section: Product
order: 5
---

Maywind runs in your Cloudflare account, so your game's data stays there. One deployment serves every game you make.

## What you get

- **One click.** The Deploy to Cloudflare button copies the code to your GitHub account and creates the Worker, its D1
  database and its key store. You choose an admin password.
- **One Worker.** D1, KV and Workers features that also run under `wrangler dev`. No other service is needed.
- **Every feature, free.** The licence allows you to use, change and self-host Maywind, commercially too, for your own
  games and studio. There are no feature tiers. You pay Cloudflare only for what you use; see [pricing](/pricing/).
- **Your own machines.** [celld]({{fact:repository}}/blob/main/doc/celld.md) runs the same Worker on servers you run,
  with data in your own S3, R2, Google Cloud Storage or Azure bucket. Workers AI and Email Service aren't available there.
- **Members, roles and an audit log.** Four roles, contained access, invite links, and a log of every change.
- **A status page.** Each deployment can publish 90 days of uptime for its own parts and your incident notes.
- **No cron needed.** Call the job runner every 5 minutes if your host has none.

## The licence

Maywind is **source-available**, under the Functional Source License (FSL-1.1-MIT). You may not offer it as a competing
product or hosted service. Each release becomes MIT-licensed two years after it is published. The Functional Source
License is not an OSI-approved licence. Read the [LICENSE]({{fact:repository}}/blob/main/LICENSE).

## Keep reading

- [Self-hosting docs](/docs/self-hosting/) and the [quickstart](/docs/quickstart/)
- [Pricing](/pricing/): what Cloudflare charges at 1k, 10k and 100k daily installs
- [Security](/security/)
