---

title: Segments and cohorts
description: Save a set of rules that picks players, then filter any chart to it or compare up to four segments side by side. Plus how cohorts work.
section: Analysis
order: 3
---

A **segment** is a saved set of rules that picks players: payers on Windows, players who finished the tutorial this week.
Narrowing a chart to one filters every metric to those players. It does not split the chart. A breakdown does that.

Save segments on the **Segments** page. Pick one in the filter bar, or compare up to four saved segments side by side as
lines.

## Rules

A segment has up to 10 rules, and matches `all` of them or `any` of them. A rule is one of:

- **An attribute.** Platform, runtime, version, country or source is, or is not, one of a list. The source is where a web
  player first came from, like `itch.io`.
- **First seen.** Within N days, or between two dates.
- **Did an event.** At least or at most some number of times, within N days.
- **Did not do an event.**
- **Spent.** At least, or less than, an amount, optionally in one currency.
- **Played for.** At least, or less than, a number of seconds.
- **An event field** compared to a value.

An event is picked by type, and optionally by name (end it with `*` for a prefix) and status.

## Rules that read in ways worth knowing

- "Spent" without a currency adds amounts as they are across currencies. A segment rule does not convert, even when a
  [reporting currency](/docs/data/currency/) is set.
- "Within N days" counts back from the last day of the chart's period.
- A rule that reads events (did, did not, spent, played for and field) without "within N days" looks at the 365 days before the last day
  of the chart's period, never further back.
- "Played for" adds up a player's sessions, each from its start to its end or its last error. "At least 10 seconds" leaves out
  bots and players whose game never started, who otherwise count as new players that never come back.
- Field rules with `>` or `<` match only fields stored as numbers. `=` and `!=` are strict about type, so the text "50" is not
  the number 50.

## Daily membership

A [config rule](/docs/live-ops/rules/) or an experiment can use a segment as its audience. For each segment that a live rule or
a running experiment uses, a daily job works out which players are in it. Only players who played in the last 30 days can be
members, and a deleted segment has none. A segment you edit or start using takes effect at the job's next run.

## Cohorts

A **cohort** is players grouped by their **first day**: the earliest day a player was seen. Retention and the cohort
heatmap count from it. A cohort is not a segment: you do not save it, it is made from the first-day dates.

Use the cohort heatmap on the Retention dashboard to compare how each day's new players came back. To look at one group of
players, such as those who joined during a launch week, make a segment with the rule "first seen between two dates".

See [Retention](/docs/analysis/retention/).

## In the API

Segments are saved per game and checked when you save them. A definition that breaks the rules is refused, and the error
says what to fix. Charts take `segment=<id>`.
