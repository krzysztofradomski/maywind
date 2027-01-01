---

title: Overview and findings
description: The Overview page says in plain words what changed in a game and where players stop, and links to the dashboard behind each sentence.
section: Analysis
order: 0
---

The **Overview** is the first page of a game. It does not start with charts. It starts with sentences.

## Headlines and findings

A **headline** is a metric's single figure for a whole period: active players, new players, day-1 and day-7 retention,
sessions, revenue, error-free sessions. Each is shown against the period before.

A **finding** is a sentence the Overview writes about what changed or where players stop. Each links to the dashboard that
shows it. In the demo game, "Paper Kites", the findings for the last 30 days read:

- Players are up 78%: 1,856 active players, against 1,044 in the period before.
- Day 1 retention rose to 46.5%: it was 39.7% in the period before.
- Players drop off most at level-06: 13% of the 970 players who reached it haven't got to the next stage yet. Some may
  still be playing.
- 3% of sessions hit an error: 268 of 8,780 sessions.
- Revenue is up 128%: 525.63 USD from 95 paying players.

The numbers come from the same metric engine that draws every chart, the API, alerts and the agent. A finding is never a
second calculation, so it agrees with the chart it links to.

## Periods and filters

Pick today, the last 7, 14, 30 or 90 days, or your own dates. The page compares the period with the one before, except
for today alone, which isn't over yet. Days are UTC.

Narrow a page to one platform, runtime, version, country or source (where web players first came from), or to a saved [segment](/docs/analysis/segments/).

## Ask about this

On a finding or a chart, **Ask about this** opens the [agent](/docs/ai/agent/) with the question filled in.

## Where to go next

Every other page of a game's analysis:

- [x] [Dashboards](/docs/analysis/dashboards/): {{fact:dashboard_count}} built-in ones, and your own
- [x] [Explore](/docs/analysis/explore/): any metric, any question
- [x] [Segments and cohorts](/docs/analysis/segments/): saved rules that pick players
- [x] [Funnels](/docs/analysis/funnels/): where players drop out of a series of steps
- [x] [Retention](/docs/analysis/retention/): day-N retention, the curve and retention from any event
- [x] [Distributions and the feature matrix](/docs/analysis/distributions/)
- [x] [Errors](/docs/analysis/errors/): error groups, statuses and regressions
- [x] [Players](/docs/analysis/players/): what one player did, step by step
- [x] [Portfolio](/docs/analysis/portfolio/): every game side by side
- [x] [Sharing](/docs/analysis/sharing/): read-only share links and templates
- [x] [Metrics reference](/docs/metrics/): every metric, generated from the code
