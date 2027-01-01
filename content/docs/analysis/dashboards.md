---

title: Dashboards
description: {{fact:dashboard_count}} default dashboards ship with every game, and you can build your own from any of the metrics, then share or save it as a template.
section: Analysis
order: 1
---

A **dashboard** is a saved arrangement of metric charts for one game. Default dashboards ship with Maywind. Custom ones
belong to the game.

## The default dashboards

| Dashboard     | What it answers                                                                                                       |
| ------------- | --------------------------------------------------------------------------------------------------------------------- |
| Engagement    | How many players play, how often, and for how long: active players, new players, sessions, session length, stickiness |
| Retention     | Whether they come back: day 1, 3, 7 and 30, the retention curve, the cohort heatmap, curves by platform and country   |
| Progression   | Where they get stuck: the funnel by stage, win rate, fails by stage, attempts                                         |
| Monetization  | What earns money: revenue, purchases, paying players, ARPDAU, ARPPU, best sellers, ads shown and ad revenue           |
| Economy       | Whether currencies balance: earned by source, spent by sink, per currency                                             |
| Custom events | What is used: counts, players and value  of your own events, the feature matrix                                       |
| Quality       | How stable the game is: error-free sessions, errors by severity, version and platform, top errors                     |
| Performance   | How fast it runs: load, response and frame rate by platform and version, boot time and memory                         |
| Audience      | Who plays and where they come from: platforms, versions, countries, sources                                           |

Every chart has a definition one click away: the "i" on the chart.

## Reading a chart

Charts follow the same rules everywhere.

- One axis, thin marks, and a legend when there are two or more series.
- A tooltip that lists every series.
- On a daily chart, a line marks each day a new version, a config change or an experiment's start or stop went live, so you
  see what moved the numbers. The tooltip says what it was.
- A table view of the same numbers.
- Colours that follow the thing: a platform keeps its colour on every chart.

A metric can be split by a **breakdown** (platform, runtime, version, country, source, and where it applies name, status, item or an
event field) and narrowed by a [segment](/docs/analysis/segments/). A breakdown splits. A segment filters.

## Your own dashboards

Editors and above can save and delete custom dashboards.

1. Press **New dashboard**, or choose **Duplicate** on a default one. Default dashboards are not edited in place.
2. Add charts from the {{fact:metric_count}} metrics. Each has a breakdown, a visualisation and a width.
3. Name it and save.

Or build a chart on the [Explore](/docs/analysis/explore/) page and press **Add to dashboard**.

## Order and hiding

Press **Arrange** in the sidebar to put a game's dashboards in your order and hide the ones it doesn't need, default ones
included. Drag a row or use its arrows, clear **Show** to hide it, then save. **Use the default order** brings everything
back.

- The arrangement belongs to the game: everyone who sees it gets the same sidebar. Editors and above can change it.
- A hidden dashboard is not deleted. Its address, share links, the command palette and the findings that link to it still
  open it.
- A dashboard made later goes to the end.

## Templates

Any dashboard can be saved as a template that every game can start a dashboard from. Owners, and admins with access to all
games, save and delete templates. Editors and above can list them. A chart whose segment or funnel the new game does not
have shows as deleted. Deleting a template leaves the dashboards made from it.

## Sharing

A custom dashboard can be shared read-only with a link. See [Sharing](/docs/analysis/sharing/).

## The Live page

The **Live** page shows events as they arrive. On the demo game, **Send demo players** makes simulated players arrive for 90
seconds, so you can see it move.
