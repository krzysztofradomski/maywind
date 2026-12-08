---

title: Retention
description: Day-1, 3, 7 and 30 retention, the retention curve and cohort heatmap, and retention from any start event to any return event.
section: Analysis
order: 5
---

**Retention** is the share of new installs that come back.

## How it is counted

Retention is strict. An install counts for day N only if it played exactly N days after its **first day**. The first day is
the earliest day Maywind saw the install. Days are UTC.

So day-1 retention is the share of installs first seen on a day that played again the next day. An install that skips day 1
and returns on day 2 is a day-2 return, not a day-1 one.

An install is one copy of a game on one device. One person on two devices counts twice.

## The Retention dashboard

- **Day 1, 3, 7 and 30 retention**, as headline figures and as a line over the days they were measured.
- **The retention curve**: the share still playing on each day after the first, up to day 30, for the period's new installs.
  It can be split by platform or country.
- **The cohort heatmap**: one row for each day's new installs, one column for each day after, so you can see whether newer
  cohorts hold on better than older ones.
- **Day-1 retention by starting version**, which is how you tell whether a release helped.

The most recent days of a curve have no value yet, because installs have not had time to return. They are left empty, not
drawn as zero.

## Retention from any event

`event_retention` takes a **start event** and a **return event** (`start=` and `back=`). Each is a type with an optional
name and status. `session_start` is any launch.

Of the installs that did the start event in the period, counted from each one's first time doing it, it shows the share that
did the return event exactly N days later. A day with fewer than 15 eligible installs is left empty.

Examples:

- Start: `design` `tutorial:complete`. Return: `session_start`. Do players who finish the tutorial come back?
- Start: `progress` `level-06` `complete`. Return: any `progress` start. Do players who beat the hard level keep playing?

Pick the start and return events on [Explore](/docs/analysis/explore/).

## Reading it

Retention drops fast after day 1 and then flattens. Look at the shape.

- A low day 1 means the first session did not give a reason to return.
- A curve that keeps falling and does not flatten means the game is not holding anyone. A curve that flattens means a core
  of players has settled in.
- Compare by platform and runtime. Browser and installed-app installs often return at different rates.
- Compare by version. If day-1 retention is higher for installs that started on 1.1.0 than on 1.0.1, the release helped.

In the demo game, over the last 30 days, day-1 retention was 46.5%, day-7 17.0%, against 39.7% and 13.0% in the period
before. The [retention guide](/guides/reading-a-retention-curve/) reads the curve step by step.

## An experiment's guardrail

Day-1 retention is one of an [experiment's](/docs/live-ops/experiments/) guardrails. A variant that wins its goal but hurts
day-1 retention is not called a winner.
