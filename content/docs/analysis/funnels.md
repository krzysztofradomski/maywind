---

title: Funnels
description: Find where players drop out: the stage funnel from your game's own stages, and custom funnels of 2 to 10 steps with a time window.
section: Analysis
order: 4
---

A **funnel** shows how many players got through a series of steps in order. Maywind has two.

## The stage funnel

The stage funnel is on the Progression dashboard. For players first seen in the period, it counts how many reached each
stage. The stage most players reached comes first, which in a game played from start to end is the game's own order. Stages
the same number reached are listed in the order they were first reached. For each stage it shows:

- how many reached it and how many completed it
- the share that completed, and the share **lost before the next stage**
- attempts, fails, win rate, and the average score

If your game has optional stages or several paths, they sit among the main ones by how many players got there, so "lost before
the next stage" can compare two stages that don't follow each other. Make a custom funnel of the path you mean.

Stages come from `progress` events. See [Plan your events](/docs/plan-events/).

In the demo game, over 30 days, 970 players reached level-06 and 870 finished it. Its win rate was 48%, against 83% to 97%
for levels 1 to 5 and 7 and 8, so it is where players stop. The [funnels guide](/guides/finding-where-players-quit/) follows that
through.

## Custom funnels

A custom funnel is 2 to 10 steps and a **window** of 1 to 720 hours. Each step is an event, picked like a segment's event:
by type, and optionally by name (end it with `*` for a prefix) and status.

For the players who did step 1 in the period, it shows how many then did each next step, in order, with:

- the share converted from the first step and from the step before
- the median time between steps

Save funnels on the **Funnels** page. A saved funnel runs as the `custom_funnel` metric, and you can pick it on
[Explore](/docs/analysis/explore/).

### How a funnel counts

- The window starts at a player's first step-1 event in the period.
- A step must come strictly after the one before it.
- A player who does step 1 again later does not restart its window. One that retries and then converts after the
  window is not counted.
- Narrow a funnel to a [segment](/docs/analysis/segments/) to compare payers with everyone else, or one platform with another.

## Choosing steps

- Start with the step that means "began", such as `tutorial:complete` or `session_start`.
- End with the step you care about, such as a purchase.
- Keep the window about as long as the journey takes. A window that is too short counts slow converters as lost.
- Fewer steps are easier to read. Add a step only when you want to know where the drop is.
