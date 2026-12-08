---

title: Overview and findings
description: The Overview page says in plain words what changed in a game and where players stop, and links to the dashboard behind each sentence.
section: Analysis
order: 0
---

The **Overview** is the first page of a game. It does not start with charts. It starts with sentences.

## Headlines and findings

A **headline** is a metric's single figure for a whole period: active installs, new installs, day-1 and day-7 retention,
sessions, revenue, error-free sessions. Each is shown against the period before.

A **finding** is a sentence the Overview writes about what changed or where players stop. Each links to the dashboard that
shows it. In the demo game, "Paper Kites", the findings for the last 30 days read:

- Players are up 78%: 1,856 active installs, against 1,044 in the period before.
- Day 1 retention rose to 46.5%: it was 39.7% in the period before.
- level-06 is where players stop: 13% of the 970 installs that reached it never got to the next stage. Its win rate is 48%.
- 3% of sessions hit an error: 455 in 8,780 sessions.
- Revenue is up 128%: 525.63 USD from 95 paying installs.

The numbers come from the same metric engine that draws every chart, the API, alerts and the agent. A finding is never a
second calculation, so it agrees with the chart it links to.

## Periods and filters

Pick the last 7, 14, 30 or 90 days. The page compares it with the period before. Days are UTC.

Narrow a page to one platform, runtime, version or country, or to a saved [segment](/docs/analysis/segments/).

## Ask about this

On a finding or a chart, **Ask about this** opens the [agent](/docs/ai/agent/) with the question filled in.

## Where to go next

Every other page of a game's analysis:

- [x] [Dashboards](/docs/analysis/dashboards/): {{fact:dashboard_count}} built-in ones, and your own
- [x] [Explore](/docs/analysis/explore/): any metric, any question
- [x] [Segments and cohorts](/docs/analysis/segments/): saved rules that pick installs
- [x] [Funnels](/docs/analysis/funnels/): where installs drop out of a series of steps
- [x] [Retention](/docs/analysis/retention/): day-N retention, the curve and retention from any event
- [x] [Distributions and the feature matrix](/docs/analysis/distributions/)
- [x] [Errors](/docs/analysis/errors/): error groups, statuses and regressions
- [x] [Portfolio](/docs/analysis/portfolio/): every game side by side
- [x] [Sharing](/docs/analysis/sharing/): read-only share links and templates
- [x] [Metrics reference](/docs/metrics/): every metric, generated from the code
