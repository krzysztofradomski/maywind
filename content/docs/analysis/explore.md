---

title: Explore
description: Ask any metric any question: split it, filter it, narrow it to a segment, compare segments, by day or by hour, with the whole question kept in the address.
section: Analysis
order: 2
---

**Explore** is the page for the question no dashboard answers.

## What you can do

- Pick a **metric** from the list. There are {{fact:metric_count}}, in {{fact:metric_groups}} groups. See the [Metrics reference](/docs/metrics/).
- **Split** it by a breakdown: platform, runtime, version, country, source and, where the metric allows it, name, status, item or an
  event field.
- **Filter** it by platform, runtime, version, country or source.
- **Narrow** it to a saved [segment](/docs/analysis/segments/), or **compare** up to four segments as lines.
- Chart it **by day or by hour**. Hourly works for the metrics marked hourly, over up to 14 days. See below.
- For the metrics that need them, pick a saved [funnel](/docs/analysis/funnels/), or the start and return events of
  [retention from any event](/docs/analysis/retention/).

## The question is in the address

The whole question is kept in the address of the page. A reload shows the same chart, and a copied link shows it to a
colleague who has access to the game.

**Add to dashboard** keeps the chart on a [dashboard](/docs/analysis/dashboards/).

## By the hour

Metrics marked hourly can be charted by the hour, in UTC, over up to 14 days. These are active and new players, sessions,
revenue, purchases, ads shown, currency earned and spent, event count and errors. In the API this is `grain=hour`.

- Today's hours stop at the current hour, so the hours still to come do not count as zeros.
- An hour's active players are the different players who sent something in that hour. Hours do not add up to the day.

## Breakdown by event field

Metrics that take an event name can be split by one of that event's fields: revenue by `hero`, fails by `difficulty`. The
seven values that weigh most are drawn, and the rest are folded into "Other". See [Event fields](/docs/event-fields/).

## From Explore to the API

Every chart on this page is a call to the same metrics API your scripts can use: `GET /api/games/{game}/metrics/{metric}`.
The [REST API reference](/docs/api/) lists the parameters. Agents read the same numbers through the `get_metric` tool.
