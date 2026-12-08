---

title: Portfolio
description: Every game you can see side by side on the Games page, with a total row, 7 or 30 days against the period before.
section: Analysis
order: 8
---

The **Games** page shows every game you can see side by side. It is the **portfolio**.

## What it shows

For the last 7 or 30 days, each game's row has:

- daily active installs: the average of daily active installs over the period, not the period's distinct active installs
  that the Overview shows
- new installs
- day 1 and day 7 retention
- sessions
- revenue
- error-free sessions

Each is shown against the period before, with a 7-day sparkline.

## The total row

The **Total** row adds counts across games. Revenue is added within one currency only, unless a
[reporting currency](/docs/data/currency/) is set. Then every game's revenue is in it, and the Total is one sum.

## How it loads

Each game's row is a request of its own (`GET /api/games/{game}/portfolio`), so the page stays within D1's query limit however
many games there are.

## Who sees what

You see the games your role gives you access to. Members limited to some games see only those rows.

## Portfolio reports

Members with access to every game can make a **portfolio report** from this page: one line of figures for each game the
maker sees, in name order, at most 10 games, with a note of how many more there are. See
[Scheduled reports](/docs/notifications/reports/).
