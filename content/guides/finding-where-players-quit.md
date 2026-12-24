---

title: Finding where players quit with funnels
description: Use the stage funnel and a custom funnel on the demo game Paper Kites to find the level where players stop, and check whether a release fixed it.
section: Resources
order: 5
---

"Players leave" is not a finding. "13% of the players who reach level 6 never get past it" is. This guide gets from one to the
other in **Paper Kites**, using numbers from the last 30 days to 2026-12-08.

## Start at the Overview

The Overview writes the finding for you:

> **Players drop off most at level-06.** 13% of the 970 players who reached it haven't got to the next stage yet. Some may
> still be playing.

Press it. It opens the Progression dashboard, with the evidence.

## The stage funnel

The funnel by stage counts, for players first seen in the period, how many reached each stage.

| Stage        | Reached | Completed | Attempts  | Fails   | Win rate  | Lost before the next stage |
| ------------ | ------- | --------- | --------- | ------- | --------- | -------------------------- |
| level-01     | 1,049   | 1,049     | 1,083     | 34      | 96.9%     | 0.1%                       |
| level-02     | 1,048   | 1,047     | 1,111     | 64      | 94.2%     | 1.2%                       |
| level-03     | 1,036   | 1,036     | 1,125     | 89      | 92.1%     | 1.2%                       |
| level-04     | 1,024   | 1,021     | 1,128     | 107     | 90.5%     | 2.6%                       |
| level-05     | 997     | 994       | 1,148     | 154     | 86.6%     | 2.7%                       |
| **level-06** | **970** | **870**   | **1,807** | **937** | **48.2%** | **12.8%**                  |
| level-07     | 846     | 839       | 980       | 141     | 85.6%     | 4.3%                       |
| level-08     | 810     | 805       | 968       | 163     | 83.2%     | 5.4%                       |

Every stage loses a few. Level 6 loses 100 players in one step, and takes 1,807 attempts to let 870 through. Players there
fail more often than they win. The stages in the table around it all have a win rate above 83%.

Two numbers to read side by side:

- **Win rate** says how hard the stage is.
- **Lost before the next stage** says what that costs. A hard stage that players beat on the third try costs nothing. A hard
  stage that players quit costs players.

Level 6 is both. That is the one to fix.

## Dig in with a custom funnel

The stage funnel puts every stage in one line, the most reached first. A **custom funnel** follows steps you pick, in a window you choose. Make one on the
**Funnels** page: tutorial, level 6 started, level 6 completed, shop opened, within 7 days.

| Step                   | Players | From the first | From the step before | Median time from the step before |
| ---------------------- | ------- | -------------- | -------------------- | -------------------------------- |
| 1. `tutorial:complete` | 686     | 100%           |                      |                                  |
| 2. level-06 start      | 596     | 86.9%          | 86.9%                | about 18 hours                   |
| 3. level-06 complete   | 517     | 75.4%          | 86.7%                | 72 seconds                       |
| 4. `shop:open`         | 305     | 44.5%          | 59.0%                | about 10 minutes                 |

Read it:

- **Between the tutorial and level 6, 13% leave.** That is the cost of getting there at all, and it is spread over the first five
  levels, not hurt by one of them.
- **Those who start level 6 and finish it do so quickly.** A median 72 seconds. The ones who succeed, succeed fast. The ones who
  do not, try again and again.
- **After a win, 59% open the shop within the window.** A win is when players spend. A hard stage that loses them takes that with
  it.

Remember how a custom funnel counts: the window starts at a player's first step-1 event in the period, each step must come
strictly after the one before, and doing step 1 again does not restart it.

## Is it one version?

Split by version. Win rate across all stages was 75.5% for players on 1.0.1, 81.1% on 1.1.0 and 81.8% on 1.1.1: the release that
made level 6 easier helped. In the demo, level 6 became easier from 1.1.0, with a bump in its win rate, and is still the worst
stage by far.

Split by platform and runtime too, on [Explore](/docs/analysis/explore/). A stage that is hard on one platform may be a
control problem and not a difficulty problem.

## Fix it, and prove it

1. Make level 6 easier with a config value, not a release. The demo has `level6_wind_speed`.
2. Test it. [Your first A/B test](/guides/first-ab-test/) does this on the same level.
3. Watch the funnel after the change. The win rate for level 6 should rise, and the share lost before level 7 should fall.
4. Set an [alert](/docs/notifications/alerts/) on day 1 retention, so a later release cannot undo it quietly.

## Ask the agent

Press ⌘J in the admin and ask "where do players quit?". The [agent](/docs/ai/agent/) reads the same funnel, and answers in a few
lines with a link to this page of the admin.

## A checklist

1. Start with the Overview's finding, or the stage funnel's "Lost before the next stage" column.
2. Compare win rate with the loss. A hard stage that nobody quits is fine.
3. Follow the players with a custom funnel, to the thing you care about.
4. Split by version, platform and runtime.
5. Change one thing, and test it.
