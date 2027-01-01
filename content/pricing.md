---

title: Pricing
description: Self-hosted Maywind is free with every feature. Cloudflare's bill is $0 for a small game and $5 a month for most indie games, with worked examples.
section: Product
order: 7
---

## Self-hosted: free, every feature

Maywind costs nothing to run yourself. The licence (FSL-1.1-MIT) lets you use, change and self-host it, commercially too,
for your own games and studio. There are no feature tiers, no event caps and no seat limits. You pay Cloudflare for the
Worker, the database and the key store in your own account.

**For most indie games that bill is $0 or $5 a month.**

## What Cloudflare charges

Find the game most like yours:

| Your game                                        | Playing a day | Cost a month  |
| ------------------------------------------------ | ------------- | ------------- |
| **A game jam entry** or free web game            | 25            | **$0**        |
| **A small game** with regular players            | 100           | **$0**        |
| **A commercial release** that found its audience | 500           | **$5**        |
| **An indie success**                             | 2,000         | **$5**        |
| **A breakout hit**                               | 10,000        | **about $39** |

- **Playing a day** means everyone who opens the game on a normal day, not new downloads. Over a month that is about ten
  times as many different people, as in our demo game: 100 a day is about 1,000 a month.
- **$0** is Cloudflare's Free plan, with one check-in a day. **$5 and up** is Workers Paid, with five check-ins a day.
- **A check-in** is you opening the Overview and two dashboards, looking at the last 30 days.

These are estimates, from rows counted on the demo game and Cloudflare's prices. Cloudflare's own bill is the truth.

### When does $0 become $5?

The Free plan is enough for about **130 people playing a day** if you check in once a day. What runs out first is
looking at charts, not collecting data: every chart reads the events in its period again. If you check in twice a day,
it is enough for about 65.

Past a daily limit, Cloudflare refuses further queries until the next day. So move to Workers Paid, $5 a month for your
whole Cloudflare account, before a launch, a sale or a festival.

### When does it cost more than $5?

At about **4,400 people playing a day** with five check-ins a day. From there the bill grows slowly: at 10,000 people a
day it is about $39, and about $96 if your team checks in ten times a day instead of five.

### What if launch day is huge?

Workers Paid counts by the month, so one big day is fine. 10,000 people playing on one day write about 2 million rows, of
the 50 million a month that the $5 includes.

### How long can I keep my events?

One database holds up to 500 MB on the Free plan and 10 GB on Workers Paid. An event takes about 270 bytes, so it fills in
about:

| People playing a day | Cloudflare plan | Time until the database is full |
| -------------------- | --------------- | ------------------------------- |
| 100                  | Free            | 2½ years                        |
| 2,000                | Paid            | 2½ years                        |
| 10,000               | Paid            | 6 months                        |

Set how many days each game keeps its events on its [Setup page](/docs/data/retention/) so it never fills. If you want to
keep everything, [export each day to your own bucket](/docs/data/exports/).

## Hosted by Maywind

Plans: {{fact:hosted_plans}}. Price: {{fact:hosted_price}}.

There is no hosted offering you can buy today. Self-hosting is the product.

## Work out your own game

Cloudflare bills by rows read and written. For each person who plays on a given day:

- The game sends about 19 events, which writes about **175 rows**.
- One check-in reads about **37,900 rows**: 20,200 for the Overview and 8,850 for each of the two dashboards.

So a game with 100 people playing a day writes 100 × 175 = 17,500 rows a day, and one check-in reads
100 × 37,900 = 3.8 million. The Free plan allows 100,000 written and 5 million read a day, so both fit.

The breakout hit, in a month of 30 days:

|                                    | Used                                            | Included in the $5 | Extra                       |
| ---------------------------------- | ----------------------------------------------- | ------------------ | --------------------------- |
| Rows read                          | 10,000 × 37,900 × 5 check-ins × 30 = 57 billion | 25 billion         | $31.85                      |
| Rows written                       | 10,000 × 175 × 30 = 53 million                  | 50 million         | $2.50                       |
| Storage, keeping 90 days of events | 5 GB                                            | 5 GB               | $0                          |
| Worker requests                    | 3.3 million                                     | 10 million         | $0                          |
| **Total**                          |                                                 |                    | **$5 + $34.35 = about $39** |

**To pay less,** look at dashboards over 7 days instead of 30. A check-in then reads about a third less. The Overview
opens on 30 days, so it costs the same.

Opening the same page again within five minutes reads nothing, once a game has 50 players: Maywind keeps the
[answers for five minutes](/docs/self-hosting/limits/#charts-are-kept-for-five-minutes). These figures don't count on it.

## How this was measured

On 2027-01-01, on a throwaway local copy of the demo game, "Paper Kites": 188,902 events from 2,280 players over 90 days.
About 184 of them played on a typical day, 1,856 in the last 30 days. The Worker's own code ran against a local D1
database, and the row counts that D1 returns and bills by were added up. The same numbers from Cloudflare's network may
differ somewhat.

**Opening a page:**

| Period  | Events in it | Rows read: the Overview | An average built-in dashboard |
| ------- | ------------ | ----------------------- | ----------------------------- |
| 7 days  | 25,717       | 1.20 M                  | 0.42 M                        |
| 30 days | 100,797      | 3.72 M                  | 1.63 M                        |

The Overview is its summary and seven charts. The nine built-in dashboards read between 0.5 M and 4.0 M rows over 30
days; Engagement reads the most.

**Sending events:** an accepted batch writes about 4 rows plus 7 for each event (the event's row and its index entries),
and reads about 3 rows plus 1 for each event.

**Assumptions, which your game will change:**

- Someone who plays on a given day sends about 19 events in about 1.6 sessions, as in the demo game. This is the biggest
  thing to change: a game that sends twice the events costs about twice the rows.
- About 10 batches of events a day for each person, and one config download for each session.
- The game has had this many players for at least 30 days. A newer game costs less, because its charts have less to read.

**Not included:** Workers CPU time (Maywind's use was not measured; 30 million ms a month are included and each further
million costs $0.02), Maywind's background jobs, the bucket you export to, your domain, and Email Service. The agent's
first 10,000 Workers AI neurons a day are free, which is about 75 questions.

## Cloudflare prices used

Read on 2026-12-18 from Cloudflare's pages for [Workers](https://developers.cloudflare.com/workers/platform/pricing/),
[D1](https://developers.cloudflare.com/d1/platform/pricing/) and its
[limits](https://developers.cloudflare.com/d1/platform/limits/),
[KV](https://developers.cloudflare.com/kv/platform/pricing/) and
[Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/):

|                  | Workers Free         | Workers Paid                             |
| ---------------- | -------------------- | ---------------------------------------- |
| Plan             | $0                   | $5 a month per account                   |
| Worker requests  | 100,000 a day        | 10 M a month, then $0.30 per million     |
| D1 rows read     | 5 million a day      | 25 B a month, then $0.001 per million    |
| D1 rows written  | 100,000 a day        | 50 M a month, then $1.00 per million     |
| D1 storage       | 5 GB                 | 5 GB, then $0.75 per GB a month          |
| KV reads         | 100,000 a day        | 10 M a month, then $0.50 per million     |
| Workers AI       | 10,000 neurons a day | 10,000 a day free, then $0.011 per 1,000 |
| D1 database size | 500 MB at most       | 10 GB at most                            |

## Questions

### Is Maywind really free?

The software is. The licence has no fee, and the hosted offering doesn't exist yet. Your Cloudflare account has its own
bill, shown above.

### Can I run several games on one bill?

Yes. The $5 is for your whole Cloudflare account. Add up the people playing all your games to find your row in the table.

### Is there a startup programme or discount?

No. Self-hosting is free for every studio, so there is nothing to discount.

### Can I resell Maywind or offer it as a hosted service?

No. The licence forbids offering it as a competing product or hosted service. Using it for your own games, or running it
for your own studio, is fine. Each release becomes MIT-licensed two years after it is published.

### Is Maywind right for a really big game?

Probably not on its own. Maywind stores every event as a row and reads the rows again for each chart, which is simple,
exact and cheap at indie sizes. Far beyond 10,000 people playing a day, one database fills up in weeks. Export the events
to your own warehouse and read them there.

### Where can I check your numbers?

[How this was measured](#how-this-was-measured) gives the method. The repository's tests work out the examples' costs again
and check how many rows an event writes (`test/unit/site.test.ts`).
