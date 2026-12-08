---

title: Reading a retention curve
description: Read the retention curve of the demo game Paper Kites: what day 1 means, why the curve bumps, how to split it, and what a release did to it.
section: Resources
order: 2
---

Retention is the first number most people look at, and the one most often misread. This guide reads the curve of **Paper
Kites**, the demo game, for the 30 days to 2026-12-08. Open **Retention** in the demo game and follow along.

## What the curve is

Take the installs first seen in the period. For each day N after their first day, count the share that played on exactly day N.
That is the curve. Day 0 is 100% by definition.

Paper Kites' curve, as the Retention dashboard draws it:

| Day after first day | 1     | 2     | 3     | 4     | 5     | 7     | 14   | 21   |
| ------------------- | ----- | ----- | ----- | ----- | ----- | ----- | ---- | ---- |
| Share still playing | 46.5% | 28.7% | 24.3% | 19.6% | 20.7% | 17.0% | 9.3% | 6.1% |

Three things to read from the shape.

**The big drop is day 1.** More than half of new installs never come back the next day. That is normal: day 1 is where the game
gets judged. Day 1 retention is 46.5%, and it was 39.7% in the period before.

**It flattens.** From day 7 the curve falls slowly. Roughly 1 in 6 installs is still around at day 7, and the decline after
that is gentle. The installs left at day 7 are the game's core audience. A curve that never flattens means the game is not
building one.

**It is not smooth.** Day 5 (20.7%) is above day 4 (19.6%). That is not a mistake. Retention here is **strict**: an install
counts for day N only if it played on exactly day N. An install that skipped day 4 and came back on day 5 is in day 5 and
not in day 4, so the curve can rise. Do not read a single day of a thin cohort.

## What the end of the curve means

The last days of the curve are empty or low, because installs first seen recently have not had time to reach them. A day with
fewer than 15 eligible installs in an event-based retention is left empty for the same reason. The days at the right of a
30-day curve have the fewest installs behind them, and are the noisiest.

Trust the early days of a curve. Wait for the late ones.

## Split it

A curve for everyone hides the groups. Split by the things that differ.

**Runtime.** In Paper Kites, installed-app installs and browser installs behave differently:

| Day | App   | Browser |
| --- | ----- | ------- |
| 1   | 50.5% | 41.7%   |
| 3   | 28.2% | 19.7%   |
| 7   | 19.3% | 14.3%   |

Someone who installed the game came back more than someone who opened a web page, which is what you would expect. It does
not mean the browser build is bad. It means two groups should not be averaged and judged as one number.

**Platform.** Day 1 retention by platform runs from 43.8% on Android to 48.9% on iOS (leaving out `other`, which has few
installs). The differences are small next to the runtime gap. Check the size of a platform before reading its curve: the
small ones jump around.

Build this on [Explore](/docs/analysis/explore/): pick `retention_curve`, split by runtime or platform.

## Judge a release

Retention is how you tell whether an update helped. Split **day 1 retention by the version the install started on**. In the
last 30 days of Paper Kites:

| Starting version | Day 1 retention (daily average) |
| ---------------- | ------------------------------- |
| 1.0.1            | 41.2%                           |
| 1.1.0            | 46.3%                           |
| 1.1.1            | 50.0%                           |

1.1.0 made level 6 easier and brought a launch spike. Retention went up. Then 1.1.1 fixed an iOS crash that 1.1.0 had
shipped, and it went up again. Both releases did something visible.

That is a good-looking table. It is not a proof: installs from different weeks differ in other ways too. For a cause, run an
[A/B test](/guides/first-ab-test/), which splits the same installs at the same time.

## Retention from any event

Day-N retention asks whether an install came back. **Retention from any event** asks whether an install that did one thing
came back and did another. In Explore, choose `event_retention`, then a start event and a return event.

- Start: `tutorial:complete`. Return: any launch. Do players who finish the tutorial come back?
- Start: `level-06` complete. Return: any stage start. Do players who beat the hard level keep going?

Each is counted from the install's first time doing the start event.

## A checklist for reading a curve

1. Is the cohort big enough? Under about 100 installs, the curve is noise.
2. Is the right end of the curve mature yet?
3. Does it flatten? Where?
4. Does it differ by runtime, platform or version?
5. If you changed something, did it change at the day of the change, and not before?

Next: [Finding where players quit](/guides/finding-where-players-quit/) goes from "they leave" to "they leave at level 6".
