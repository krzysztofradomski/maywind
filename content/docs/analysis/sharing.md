---

title: Sharing
description: Share a custom dashboard read-only with a link that needs no sign-in, can expire and can be revoked, and save dashboards as templates.
section: Analysis
order: 9
---

A **share link** is a secret address that shows one custom dashboard of a game, read-only, to someone who is not signed in.
Use it for a publisher, a designer or a teammate who does not need an account.

## Making one

An editor or higher, signed in, can share a custom dashboard. A built-in dashboard is shared once duplicated.

1. Open the custom dashboard.
2. Choose **Share link…**.
3. Optionally set an expiry, from 1 to 365 days.
4. Copy the link. It is shown once.

The link looks like `/#/s/<token>`. Its token stays in the address's hash, travels only in the `x-maywind-share` header and is
stored as a hash.

## What it can do

- Show that dashboard, with the charts as drawn.
- Change the period and the filter bar.

It cannot ask for other segments, funnels or fields, and cannot reach errors, config, members or any write. It never shows
the agent.

## Revoking and expiry

A link can be revoked, and that takes effect at once. It stops working when:

- it expires
- the member who made it is disabled or deleted, or loses access to the game

A link made with the admin token, or by a member before their sessions were reset, keeps working until revoked. API tokens
cannot make links.

## Limits

Requests that carry a share link are limited to 300 a minute per address. Several viewers behind one office address share it.
A dashboard's page load is one request for each chart and a few more.

## Templates

To reuse a dashboard layout across games, save it as a **template**. See [Dashboards](/docs/analysis/dashboards/).
