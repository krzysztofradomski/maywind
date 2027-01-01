---

title: Retention and erasure
description: Choose how many days a game keeps its events, and erase one install's data when a player asks.
section: Data
order: 4
---

## How long events are kept

Each game keeps its events for as long as you choose: 7 to 3650 days, or forever. Set it on the game's **Setup** page
(`PATCH /api/games/{game}` with `retention_days`).

The daily `prune` job, from 03:00 UTC, deletes the events of days before the cut-off. Installs stay.

Export a day to your bucket first if you want to keep it. The [export](/docs/data/exports/) runs the day after, long before
any retention period.

The **Settings** page shows how much the database holds. From 80% of what Cloudflare allows (500 MB on Workers Free, 10 GB on
Workers Paid), every page of the admin says so to those who manage the deployment. Once it is full, new events are not stored.

This is the game's **retention period**. It is not [retention](/docs/analysis/retention/), the share of installs that come back.

## Erasing an install

When a player asks for their data to be erased, ask them for their install id. Show `installId()` where they can copy it:

- `installId()` in the TypeScript SDK and in Swift
- `install_id()` in Rust and C++
- `Maywind.install_id()` in Godot

On the game's **Setup** page, use **Erase an install**. It deletes, in that game:

- the install's events
- its first-seen record
- its A/B assignments
- its segment membership

It is `POST /api/games/{game}/installs/{install}/erase`, and it cannot be undone.

- A very heavy install may need the call repeated. The answer's `more` says so.
- If the same install sends again, it is counted as a new install.
- The audit log keeps the id's SHA-256, not the id.
- Events already exported to your bucket are yours to delete there.

## Why no names

Maywind keeps no names, emails or addresses, so it cannot look a person up. The install id is the only handle, and the player
has to give it. See [Privacy and opt-out](/docs/privacy-and-opt-out/).

## Other housekeeping

The `prune` job also deletes audit entries older than 400 days, health counts older than 90, status-page days older than 91,
used or expired invites, expired API tokens, and share links 30 days after they expire or are revoked. A revoked API token is
kept, and refused, until it expires, if it has an expiry.
