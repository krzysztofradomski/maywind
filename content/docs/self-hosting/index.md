---

title: Self-hosting overview
description: Run Maywind in your own Cloudflare account or on your own machines, and keep an eye on its health.
section: Self-hosting
order: 0
---

Maywind is one Cloudflare Worker with a D1 database and a KV store. One deployment serves every game you make. You pay
Cloudflare only for what you use, and Maywind has no hosted-only parts.

## In this section

- [x] [Deploy to Cloudflare](/docs/self-hosting/deploy/): the button, or by hand
- [x] [Bindings and settings](/docs/self-hosting/settings/): what the Worker is given, and what you can change
- [x] [Upgrading](/docs/self-hosting/upgrading/): move to a newer version
- [x] [celld](/docs/self-hosting/celld/): run it on your own machines
- [x] [Security checklist](/docs/self-hosting/security-checklist/): what to set on your own domain, most important first
- [x] [Status page](/docs/self-hosting/status-page/): a public page about the deployment's own health
- [x] [Limits and costs](/docs/self-hosting/limits/): what it costs, and where it stops

## Deploy

The [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/krzysztofradomski/maywind) button
copies the code to your GitHub account and sets up the Worker, its database and its key store in your Cloudflare account. You
pick an admin password, and you pay Cloudflare only for what you use. To run it on your own servers instead, see
[celld](/docs/self-hosting/celld/).

## Status page

Each deployment has a public status page about its own health, with nothing about any game: 90 days of uptime for each part
(event collection, remote config, the admin and API, background jobs) and your incident notes. It lives at `/status/` on your
deployment and is off until you switch it on, under **Settings → Status page**, or by naming a hostname for it in
`STATUS_HOST`.

A check runs every 5 minutes inside the Worker. A part reads as down when its last check failed or is more than 15 minutes old,
so an outage shows as silence rather than a cause.

The [Status page](/docs/self-hosting/status-page/) docs have the rest.
