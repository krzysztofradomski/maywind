---

title: Status page
description: A public page about your deployment's own health, with 90 days of uptime for each component and your incident notes, and nothing about any game.
section: Self-hosting
order: 5
---

The **status page** is a public page about the deployment's own health, with nothing about any game: 90 days of uptime for each
component, and incident notes. It lives at `/status/` on your deployment, and its data is at `/status.json`.

It is off until you switch it on in one of two ways:

- **Settings → Status page** makes it public on the admin's own address.
- **`STATUS_HOST`**, a variable in `wrangler.jsonc` that is empty by default, names a hostname such as `status.example.com` on
  which the page is always public, whatever the setting says. Route that hostname to the Worker as well.

The public demo's hostname never serves it.

## Components

| Component        | What a check does                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------- |
| Event collection | Reads the key store, and writes to it about once an hour                                                             |
| Remote config    | Reads a config                                                                                                       |
| Admin and API    | Runs `SELECT 1` on D1                                                                                                |
| Background jobs  | Writes to the job table                                                                                              |
| Email, AI        | Shown only when the Worker has that binding, and counted as up while it does: nothing is sent and no model is called |

The heartbeat for event collection uses some 24 of the Free plan's 1000 key-store writes a day.

## How down is decided

The `status` job records a check for each component every 5 minutes. This is the **heartbeat**.

- A component reads **up** when its latest check passed and is less than 15 minutes old. Otherwise it reads **down**.
- A day's bar is the share of that day's 5-minute slots with a passed check.
- A slot with no check counts as down, once the component has been checked at all. When the cron stops, the heartbeat stops and
  the page turns down. A missing heartbeat is never read as up.
- Before a component's first check, nothing is known of it.

The checks run inside the Worker, so the page shows an outage as silence, not a cause. It cannot report a Worker that is down,
except as missing heartbeats.

Where there is no cron, call `POST /api/jobs/run` every 5 minutes. See [Bindings and settings](/docs/self-hosting/settings/#running-jobs-without-cron).

## Cost of the page

Each check is added to its component's count for the day, so the page reads one row per component and day, at most 540. The
answer, a 404 too, is kept for a minute in Cloudflare's cache at each location. Polling the page costs at most one database read
a minute per location, and switching the page on or off shows elsewhere within a minute.

## Incident notes

Members with access to every game add, resolve and delete incident notes under Settings. You can have up to 100. The page shows
the open ones and those resolved in the last 90 days, at most 50.

## The hosted address

The maywind.app deployment's own page is public at [status.maywind.app/status/](https://status.maywind.app/status/), through
`STATUS_HOST`. If you host your own, set your own hostname there, or leave it empty.
