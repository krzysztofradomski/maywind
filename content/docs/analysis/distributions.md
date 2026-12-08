---

title: Distributions and the feature matrix
description: See a number as bars instead of an average, and see every custom event by how many installs use it and how often.
section: Analysis
order: 6
---

An average hides a few very long sessions or a few big spenders. These two views show the shape.

## Distributions

A **distribution** draws a number as bars. Each bar counts the sessions or installs whose value fell in a range. A line marks
the median, and the tooltip gives the 90th percentile.

Maywind has distributions for:

- session length
- sessions per install
- playtime per install
- attempts per stage
- spend per paying install
- the value of one of your events, or of one of its fields

How they are drawn:

- Bars run from the 1st to the 99th percentile in 20 bins.
- The scale is logarithmic when the values span orders of magnitude.
- Counts of whole things, such as attempts and sessions, use whole-number bins.
- A distribution sorts at most 200,000 values and says so when it used fewer than all.

Use one when an average surprises you. A mean session of five minutes can be a hundred one-minute sessions and a few
hour-long ones.

## The feature matrix

The **feature matrix** shows every custom event as a point.

- **Across: reach.** The share of the period's active installs that did it.
- **Up: frequency.** How many times per active day, among the installs that did it.

| Corner       | Means                                |
| ------------ | ------------------------------------ |
| Top right    | Core: many installs, often           |
| Top left     | Niche power use: few installs, often |
| Bottom right | Tried once: many installs, rarely    |
| Bottom left  | Rare                                 |

It shows the 50 most reached events. To look at a family of events, end a name with `*`.

An event in the bottom right is a feature everyone sees and few return to. An event in the top left may be a feature for
your most committed installs. Both are worth a look before you decide what to build or cut.

The matrix is on the Custom events dashboard. See [Plan your events](/docs/plan-events/) for how to name events so a family
groups together.
