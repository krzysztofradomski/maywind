---

title: Your first A/B test, from plan to rollout
description: Plan, run, read and roll out an A/B test on level 6 of the demo game Paper Kites, and see why the honest answer after 14 days is still "not yet".
section: Resources
order: 3
---

In **Paper Kites**, level 6 is where players stop. This guide tests a fix: make the level easier for half the installs, and see
whether it helps. It follows the demo's own test, "Is level 6 too hard?", which has run for 14 days as of 2026-12-08.

You will plan the test, wire it to the game, run it, read the verdict and roll out a winner. The demo's verdict is a good one to
learn from, because it says to wait.

## 1. Start from a number the game reads

An experiment changes **remote config** values. So first the game must read a number it can be told to change:

```ts
const wind = maywind.config("level6_wind_speed", 1); // 1 is the fallback
maywind.onConfig(() => applyWind());
```

`level6_wind_speed` is 1 in the base config. A lower number is a gentler level. Nothing else in the game needs to know about the
test.

## 2. Plan it in a draft

On **A/B tests**, make an experiment and leave it a draft. A draft can still change. A running test keeps its goal and variants.

| Part              | Paper Kites                                                                  |
| ----------------- | ---------------------------------------------------------------------------- |
| Id and name       | `level6_difficulty`, "Is level 6 too hard?"                                  |
| Variants          | `control`, with no values, and `easier`, with `level6_wind_speed` set to 0.8 |
| Weights           | 1 and 1: half the installs each                                              |
| Audience, traffic | Everyone, 100%                                                               |
| Goal              | `shop:buy`, a custom event                                                   |

Three choices matter more than the rest.

**One change.** The `easier` variant changes one number. If it changed three, a win would not say which one did it.

**A goal you can act on.** `shop:buy` is a player spending coins in the shop. Revenue per install, day 7 retention or stages per
install are other plan metrics. Pick the one the change is meant to move. The goal, the variants and the plan's metric and effect can change only while the test is a draft.

**A change worth finding.** The plan's **minimum detectable effect** is the smallest relative change you care about. Paper Kites
used the default, 10%: a change of one tenth in `shop:buy`. That is a small effect to look for, and it sets how many installs
the test needs. The page tells you.

## 3. Read the sample size before you start

The test page shows the **sample size** the plan needs for each variant, and the **days left** at the game's current rate of
new installs. For this test, on 2026-12-08:

> Still collecting: each variant needs about 3,235 installs to show a 10% change in `shop:buy`. About 174 more days.

That sentence is the plan telling you something before you have wasted a month. Paper Kites gets about 35 new installs a day.
A 10% effect needs 3,235 per variant, which would take almost half a year.

The sample size grows quickly as the effect you look for shrinks: looking for a change a third of the size takes roughly nine
times as many installs. So you have three honest choices:

- Look for a bigger effect. If the change is meant to be big, say so in the plan.
- Judge on a metric with more events than `shop:buy`.
- Send more installs through the test, with traffic and audience.

The one thing not to do is start the test and check it every day, hoping for a number you like.

## 4. Run it

Press start. From then on:

- Each install lands in a variant by a stable hash, and stays there.
- The game reads `config("level6_wind_speed", 1)` and gets 0.8 if it is in `easier`.
- The SDK reports the variant with its events, so every metric can be split by it.

On the demo game, the test has run for 14 days. The page shows the results per variant.

## 5. Read the results

On 2026-12-08, the demo's results:

| Variant   | Installs | Reached the goal `shop:buy` | Payers    | Day 1 retention | Revenue per install |
| --------- | -------- | --------------------------- | --------- | --------------- | ------------------- |
| `control` | 235      | 78 (33%)                    | 7 (3.0%)  | 88 of 196 (45%) | 0.11 USD            |
| `easier`  | 208      | 74 (36%)                    | 16 (7.7%) | 93 of 174 (53%) | 0.34 USD            |

It looks as if `easier` is winning. More payers, better retention, three times the revenue per install.

The **verdict** does not agree, and it is right.

- On the goal, `easier` is 7% ahead of `control`, with an interval from -20% to +34%, and p = 0.60. That includes "worse".
- Day 1 retention is 19% ahead, with p = 0.10. Closer, not there.
- Seven payers against sixteen is a count that a few lucky installs can move.

So the verdict stays: **still collecting**. Before the planned sample is in, Maywind calls a variant a winner or a loser only at
p < 0.001. This is by design. The numbers look good often enough, and by chance often enough, that stopping on a good-looking
day is how teams ship changes that do nothing.

### The other things the verdict checks

- **A broken split.** 235 and 208 installs from a 1:1 split is within chance (a chi-square check on the weights agrees). If a
  variant got far more or fewer installs than its weight, the split is broken and no result is trusted.
- **Guardrails.** Day 1 retention and error-free sessions. A variant that wins its goal but hurts either is reported as a
  guardrail, not a win.
- **A group of at least 30 installs.** Below that there is no verdict at all.

## 6. Decide

When the verdict arrives, it says what to do:

- **A winner.** Roll it out.
- **A loser or no difference.** Stop the test. The base config stays.
- **A guardrail or a broken split.** Look at it yourself. Nothing acts on these automatically.
- **Still collecting.** Wait.

The daily review can tell you when the answer is clear, with the plan's `auto`: `stop` says when to stop the test, `rollout` also
says when a winner is ready. It never acts for you. See [Automatic actions](/docs/live-ops/automatic-actions/). Start with `off`.

## 7. Roll out a winner

On the Experiments page, send the winning variant to a percent of players.

- At **100%**, its values join the base values. `level6_wind_speed` becomes 0.8 for everyone. No rule is left behind.
- Below 100%, they become a rule named `exp:level6_difficulty` at that percent, with the test's audience. Start at 10%, watch
  the errors and day 1 retention, then raise it. The same installs stay in as the percent grows.

The new config version and the test's stop are saved together. As with any publish, it is refused if someone else published at
the same moment.

## What to take away

- Plan in a draft, and read the sample size before you start.
- Change one thing.
- Do not stop a test on a good-looking day.
- A verdict of "still collecting" is a result.

See [Experiments](/docs/live-ops/experiments/) for how the statistics work, and [Rules and rollouts](/docs/live-ops/rules/) for
what a rollout leaves in the config.
