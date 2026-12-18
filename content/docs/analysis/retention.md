---

title: Retention
description: Day-1, 3, 7 and 30 retention, the retention curve and cohort heatmap, and retention from any start event to any return event.
section: Analysis
order: 5
---

**Retention** is the share of new players who come back.

## How it is counted

Retention is strict. A player counts for day N only if they played exactly N days after their **first day**. The first day is
the earliest day Maywind saw the player. Days are UTC.

So day-1 retention is the share of players first seen on a day that played again the next day. A player who skips day 1
and returns on day 2 is a day-2 return, not a day-1 one.

Maywind knows a player as an install, not as a person. What that means depends on where the game runs.

## What counts as an install

An install is one copy of a game on one device, known by a random id the SDK makes the first time the game runs. In a
browser nothing is installed, so an install is **one browser at one web address**. It counts as soon as the SDK starts,
even if the visitor never gets past the title screen.

|                              | In a browser                                                                               | Native SDKs                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Where the id is kept         | The browser's storage for that address                                                     | A file in the game's own data folder               |
| One person counts twice      | On two devices, in two browsers, or at two addresses (`example.com` and `www.example.com`) | On two devices                                     |
| Several people count once    | When they share a browser                                                                  | When they share a login on one device              |
| A returning player looks new | After clearing site data, in a private window, or in Safari after 7 days                   | After deleting and reinstalling the app on a phone |

Safari deletes what a site stored after 7 days of using Safari without touching that site. So **retention in browsers
reads lower than it really is**, day 7 and day 30 most of all. Compare browser numbers with browser numbers, and split by
runtime before comparing them with an app.

A few cases sit in between:

- **Web games in an app** (Capacitor, Electron) use the web SDK, so the id is in the web view's storage. There are no
  other browsers or private windows there, but a phone's system can clear it when space runs low.
- **Godot web exports** run in a browser, so the browser column applies.
- **Apple TV** keeps no permanent files for an app. The id is in the cache folder, which the system may empty.

Players who opted out are not counted, and neither is a download that was never opened, so expect fewer players than a
store reports. To count only those who started playing, make a [funnel](/docs/analysis/funnels/) whose first step is a
`progress` start.

## The Retention dashboard

- **Day 1, 3, 7 and 30 retention**, as headline figures and as a line over the days they were measured.
- **The retention curve**: the share still playing on each day after the first, up to day 30, for the period's new players.
  It can be split by platform or country.
- **The cohort heatmap**: one row for each day's new players, one column for each day after, so you can see whether newer
  cohorts hold on better than older ones.
- **Day-1 retention by starting version**, which is how you tell whether a release helped.

The most recent days of a curve have no value yet, because players have not had time to return. They are left empty, not
drawn as zero.

## Retention from any event

`event_retention` takes a **start event** and a **return event** (`start=` and `back=`). Each is a type with an optional
name and status. `session_start` is any launch.

Of the players who did the start event in the period, counted from each one's first time doing it, it shows the share that
did the return event exactly N days later. A day with fewer than 15 eligible players is left empty.

Examples:

- Start: `design` `tutorial:complete`. Return: `session_start`. Do players who finish the tutorial come back?
- Start: `progress` `level-06` `complete`. Return: any `progress` start. Do players who beat the hard level keep playing?

Pick the start and return events on [Explore](/docs/analysis/explore/).

## Reading it

Retention drops fast after day 1 and then flattens. Look at the shape.

- A low day 1 means the first session did not give a reason to return.
- A curve that keeps falling and does not flatten means the game is not holding anyone. A curve that flattens means a core
  of players has settled in.
- Compare by platform and runtime. Browser and installed-app players often return at different rates.
- Compare by version. If day-1 retention is higher for players who started on 1.1.0 than on 1.0.1, the release helped.

In the demo game, over the last 30 days, day-1 retention was 46.5%, day-7 17.0%, against 39.7% and 13.0% in the period
before. The [retention guide](/guides/reading-a-retention-curve/) reads the curve step by step.

## An experiment's guardrail

Day-1 retention is one of an [experiment's](/docs/live-ops/experiments/) guardrails. A variant that wins its goal but hurts
day-1 retention is not called a winner.
