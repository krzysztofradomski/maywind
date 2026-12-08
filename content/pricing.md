---

title: Pricing
description: Self-hosted Maywind is free with every feature. You pay Cloudflare for what you use, estimated here at 1k, 10k and 100k daily installs from measurements.
section: Product
order: 7
---

## Self-hosted: free, every feature

Maywind costs nothing to run yourself. The licence (FSL-1.1-MIT) lets you use, change and self-host it, commercially too,
for your own games and studio. There are no feature tiers, no event caps and no seat limits. You pay Cloudflare for the
Worker, the database and the key store in your own account.

## Hosted by Maywind

Plans: {{fact:hosted_plans}}. Price: {{fact:hosted_price}}.

There is no hosted offering you can buy today. Self-hosting is the product.

## What Cloudflare charges

These are estimates. They come from rows counted on the demo game, Cloudflare's prices read on 2026-12-09, and
assumptions that are listed below, so change them to fit your game. Cloudflare's own bill is the truth.

**Per month, on Workers Paid ($5 a month), for a game with this many daily installs.**

| Daily installs                       | 1,000  | 10,000        | 100,000          |
| ------------------------------------ | ------ | ------------- | ---------------- |
| Worker requests                      | 0.33 M | 3.3 M         | 33 M             |
| D1 rows written                      | 6.3 M  | 63 M          | 630 M            |
| D1 rows read: events arriving        | 1.4 M  | 14 M          | 143 M            |
| D1 rows read: you reading charts     | 6.7 B  | 67 B          | 669 B            |
| KV reads (remote config)             | 48 k   | 480 k         | 4.8 M            |
| Workers AI, 20 agent questions a day | free   | free          | free             |
| **Estimated cost**                   | **$5** | **about $60** | **about $1,240** |

How the cost is worked out, from [Cloudflare's prices](#cloudflare-prices-used):

- **1,000:** everything is inside what the $5 plan includes.
- **10,000:** writes are 13 M over the 50 M included ($13). Reads are 42 B over the 25 B included ($42). Total $5 + $13 +
  $42.
- **100,000:** requests are 23 M over the 10 M included ($7). Writes are 580 M over ($580). Reads are 644 B over ($644).
  Total $5 + $7 + $580 + $644.

What these numbers say. At this scale **D1 writes and reads are the cost**, and the Worker itself is cheap. Reads grow
with the size of the window a chart covers, because Maywind reads events and doesn't keep pre-added totals. If you read
charts over 7 days instead of 30, chart reads fall to about a quarter. Shorter retention and fewer chart loads cut them
too, and the daily bucket export lets you do heavy analysis in your own warehouse instead.

**On the Free plan** Workers allows 100,000 requests, D1 allows 5 M rows read and 100,000 rows written, and KV allows
100,000 reads and 1,000 writes, each a day. **Reads run out first**, because each chart reads the events in its window
again:

- A daily install sends about 19 events a day, so a 30-day window holds about 19 × 30 = 570 events for each daily
  install.
- The Overview's summary reads about 29 rows for each event in a 30-day window: 29 × 570 ≈ 16,500 rows for each daily
  install, every time the Overview is opened.
- 5 M rows a day ÷ 16,500 ≈ 300. So one 30-day Overview load a day uses all of Free's reads at about **300 daily
  installs**, and the 10 loads a day assumed below at about **30**. With the 50 chart loads as well (about 2 rows for each
  event, so 50 × 2 × 570 = 57,000 more rows per daily install) it is about **20**.

Writes would run out later, at about 470 daily installs (about 210 rows written per daily install: 100,000 ÷ 210 ≈ 470).
Reading 7-day charts instead of 30-day ones, and opening them less often, moves the read limit up. Past a limit,
Cloudflare refuses further queries until the next day.

Not included: Workers CPU time (30 M ms a month are included and each further million costs $0.02; Maywind's use was not
measured), storage (about 350 bytes per event with its indexes; the first 5 GB are included, then $0.75 per GB a
month), the bucket you export to, the domain, and Email Service.

## How this was measured

On 2026-12-08, on a throwaway local copy of the demo game ("Paper Kites": 189,282 events, 2,280 installs, 90 days). The
Worker's own code ran against a local D1 database, and every statement's `meta.rows_read` and `meta.rows_written`, the
numbers D1 returns and bills by, were added up. The database and its state were deleted afterwards. The same numbers
from Cloudflare's network may differ somewhat.

**Per event.** One batch posted to `/v1/e`, as an SDK sends it:

| Events in the batch | Rows written | Rows read | Queries |
| ------------------- | ------------ | --------- | ------- |
| 1                   | 13           | 4         | 4       |
| 5                   | 49           | 8         | 4       |
| 10                  | 94           | 13        | 5       |
| 25                  | 229          | 28        | 8       |
| 50                  | 454          | 53        | 13      |
| 100                 | 904          | 103       | 23      |

So an accepted batch costs about **4 rows written plus 9 for each event**, and **3 rows read plus 1 for each event**. The
nine are the event's row and its index entries.

**Per chart.** Each of the 73 distinct charts on the Overview and the nine built-in dashboards, loaded once over 7, 30
and 90 days. A chart reads events, so what it costs depends on how many are in its window:

| Window  | Events in it | Rows read per chart: lowest | median  | highest   | The Overview's summary |
| ------- | ------------ | --------------------------- | ------- | --------- | ---------------------- |
| 7 days  | 26,140       | 475                         | 52,281  | 251,361   | 1.10 M                 |
| 30 days | 101,390      | 2,123                       | 202,781 | 730,344   | 2.91 M                 |
| 90 days | 189,855      | 4,585                       | 379,711 | 1,672,886 | 4.05 M                 |

The median chart reads about **2 rows for each event in its window**. The highest was Stickiness. The summary runs 27
queries and reads about 29 rows for each event in a 30-day window. A chart writes nothing.

**Assumptions in the monthly table.**

- A daily active install sends about 19 events and has about 1.6 sessions, as in the demo game. The demo's installs
  played 5.5 minutes a session on average. A different game will differ, and this is the biggest thing to change.
- About 6 event batches and 1 config download for each session, so about 11 requests for each daily install. The SDK
  sends every 10 seconds while it has something to send, so a session of many events sends more batches, and a
  small one fewer.
- The game has had the same number of daily installs for 30 days, so a 30-day chart reads 30 days of events.
- Your team makes 10 Overview loads and 50 chart loads a day, all over 30 days.
- Remote config is read from KV once for each session. Config responses are also cached for 60 seconds, so this is a
  high estimate.
- The agent: 20 questions a day at about 128 neurons each is about 2,600 neurons, inside Workers AI's free 10,000 a day.

## Cloudflare prices used

Read on 2026-12-09 from Cloudflare's pages for [Workers](https://developers.cloudflare.com/workers/platform/pricing/),
[D1](https://developers.cloudflare.com/d1/platform/pricing/),
[KV](https://developers.cloudflare.com/kv/platform/pricing/) and
[Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/):

|                 | Workers Free         | Workers Paid                             |
| --------------- | -------------------- | ---------------------------------------- |
| Plan            | $0                   | $5 a month per account                   |
| Worker requests | 100,000 a day        | 10 M a month, then $0.30 per million     |
| D1 rows read    | 5 million a day      | 25 B a month, then $0.001 per million    |
| D1 rows written | 100,000 a day        | 50 M a month, then $1.00 per million     |
| D1 storage      | 5 GB                 | 5 GB, then $0.75 per GB a month          |
| KV reads        | 100,000 a day        | 10 M a month, then $0.50 per million     |
| Workers AI      | 10,000 neurons a day | 10,000 a day free, then $0.011 per 1,000 |

## Questions

### Is Maywind really free?

The software is. The licence has no fee, and the hosted offering doesn't exist yet. Your Cloudflare account has its own
bill, shown above.

### Can I reach the Free plan's limits?

Yes, and reads run out first. Each 30-day Overview load reads about 16,500 rows for each daily install, so Free's 5 M
reads a day last for one load a day up to about 300 daily installs, or ten loads a day up to about 30. Writes run out
later, at about 470 daily installs. The [arithmetic is above](#what-cloudflare-charges). Maywind's background jobs are
built to fit the Free plan's per-request limits, and the [self-hosting docs](/docs/self-hosting/) say where it stops
fitting.

### Is there a startup programme or discount?

No. Self-hosting is free for every studio, so there is nothing to discount.

### Can I resell Maywind or offer it as a hosted service?

No. The licence forbids offering it as a competing product or hosted service. Using it for your own games, or running it
for your own studio, is fine. Each release becomes MIT-licensed two years after it is published.

### Why do the numbers go up so fast at 100,000 daily installs?

Because every event is stored as a row, and every chart reads the rows again. That is simple and exact, and it is cheap
for indie-sized games. At the top of this table you may prefer to export to your own warehouse and read charts there.

### Where can I check your numbers?

The table above gives the method. The per-event costs and the plans of the background jobs are also tested in the
repository (`test/unit/plans.test.ts`).
