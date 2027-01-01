---

title: Limits and costs
description: What Maywind costs to run on Cloudflare, which Cloudflare limits matter on the Free plan, and every limit Maywind itself has.
section: Self-hosting
order: 6
---

You pay Cloudflare directly for what Maywind uses, and nothing to anyone else. This page says what uses what, and where it
stops.

## What Maywind uses

| Cloudflare product | What Maywind uses it for                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------- |
| Workers            | Every request: events in, config out, the admin, the API, MCP, and the jobs every 5 minutes |
| D1                 | The events and everything else. Reads and writes are counted in rows                        |
| KV                 | Each game's key, its live config, the status heartbeat, and your source maps                |
| Workers AI         | The [agent](/docs/ai/agent/) only, and only if you use it                                   |
| Email Service      | Email [channels](/docs/notifications/channels/) only, and only if you turn it on            |
| R2                 | The [export](/docs/data/exports/) only, and only if you choose it                           |

Prices and free allowances change. Read them on Cloudflare's own pages: [Workers](https://developers.cloudflare.com/workers/platform/pricing/),
[D1](https://developers.cloudflare.com/d1/platform/pricing/), [KV](https://developers.cloudflare.com/kv/platform/pricing/) and
[Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/).

## What a write costs

- Each accepted batch upserts two health rows: one for `ok` and one for its SDK id.
- Each event writes 7 rows: its own row and 6 index entries. Five indexes hold every event (`events_by_day`,
  `events_in_order`, `events_by_ts`, `events_by_install` and `events_by_type_ts`, which the Health
  checklist reads), and the unique index `events_once` on install, session and event number, which
  stores a resent event once, holds every event the SDKs send, as they number them all.
- An error adds one more entry (`events_by_fp`, by its fingerprint), and an event with fields one more
  (`events_with_fields`).

That matches what [pricing](/pricing/#how-this-was-measured) measured: an accepted batch writes about 4 rows plus 7 for
each event.

D1's free allowance is counted in rows read and rows written a day for the whole deployment, so every chart, check and
export draws on it. Maywind's own rule is that no statement a 5-minute job, the job runner or the public status page runs may
read a growing table whole, and a test checks it.

### Charts are kept for five minutes

A chart or an Overview asked for again within five minutes gets the same answer, without reading D1. It is kept in
Cloudflare's cache at the location that answered, for everyone who may see that game. So the charts of a busy game can be up
to five minutes behind; the Live page never is. A game with fewer than 50 players is always read fresh, so you see each test
event as it arrives. Answers for [agent tools](/docs/ai/mcp/), reports and alerts are not kept.

## Cloudflare limits that matter on the Free plan

- **CPU: 10 ms** per invocation. Sign-in takes about 10 ms, so check that it works. The browser download uses a page size of
  2,000 events for the same reason. The bucket export of a big day can exceed it, so it needs Workers Paid beyond small games.
- **50 D1 queries and 50 subrequests** per invocation. A job tick spends at most 45 of each. A chat with the agent reserves its
  queries and stops at 30.
- **500 MB** in the database (10 GB on Workers Paid). The Settings page shows its size, and the admin warns from 80%. See
  [How long events are kept](/docs/data/retention/#how-long-events-are-kept).
- **1,000 KV writes** a day. The status heartbeat uses some 24, and each [source map](/docs/errors-and-stacks/#source-maps) you
  send one.
- **10,000 Workers AI neurons** a day, free on Free and Paid. See [Costs](/docs/ai/costs/).
- **Email Service on Free** sends only to verified recipients.

## Maywind's own limits

### What a game may send

Made from `sdk/wire.ts`, the rules the SDKs and the Worker share, as in the [event reference](/docs/events/#limits).

{{wire_limits}}

### What the deployment allows

| What                  | Limit                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------- |
| Event age             | 30 days                                                                               |
| Event rate            | 5000 requests per 10 seconds per game key, 250 of them from one address (or IPv6 /56) |
| Remote config         | 32 KB, up to 20 rules                                                                 |
| Experiment variants   | 2 to 6 each                                                                           |
| Alerts                | 50 per game, 5 checked every 5 minutes, up to 3 channels each                         |
| Reports and channels  | 20 reports (10 per game, and 10 for the portfolio) and 20 channels per deployment     |
| Portfolio report      | 10 games                                                                              |
| Raw events API        | 92 days a request, 10,000 events a page                                               |
| Export file           | 50,000 events                                                                         |
| Segments              | 10 rules each, 4 compared at once                                                     |
| Custom funnel         | 2 to 10 steps, a window of 1 to 720 hours                                             |
| A distribution        | At most 200,000 values sorted                                                         |
| Members' game list    | 200 games                                                                             |
| Sign-in tries         | 10 a minute per address, and 30 a minute per email                                    |
| Share-link requests   | 300 a minute per address                                                              |
| Jobs on the Free plan | 45 D1 queries and 45 deliveries a tick, 288 games a day for the per-game jobs         |

## Known limits

- Two browser tabs of one game share one saved queue, and each overwrites the other's copy.
- Unless a [reporting currency](/docs/data/currency/) is set, revenue is summed per currency, and dashboards show your most used
  one.
- Events that arrive for a day after its export ran are not exported.
- A paging cursor can skip an event if an install's erasure removed the deployment's very newest events between two pages.
- The status page's checks run inside the Worker, so it cannot report a Worker that is down except as missing heartbeats.
- A/B results compare each variant with the first and need at least 30 players per group.
