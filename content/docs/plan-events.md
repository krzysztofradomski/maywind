---

title: Plan your events
description: Decide what your game reports before you ship it: stages, purchases, currencies, custom events and fields, with naming rules that keep the data usable.
section: Getting started
order: 2
---

An event you did not send cannot be charted later, and an event you named badly is hard to find. Spend an hour on this
page before you ship, because the names live in every build you release.

The SDK calls below are the TypeScript ones. The other SDKs have the same calls. See [Choosing an SDK](/docs/choosing-an-sdk/).

## What Maywind records without being asked

- Sessions: start and end, from `init` and from time in the background.
- The platform and the runtime, found by the SDK. Only that one word is sent, never the user agent.
- The country, a two-letter code that Cloudflare finds at the edge.
- In a browser: the site or the `utm_source` a player's first visit came from. Share the game as
  `https://your-game.example/?utm_source=newsletter` and its players show up as `newsletter`.
- In a browser: load, response and frame-rate [measurements](/docs/measurements/), and uncaught [errors](/docs/errors-and-stacks/).

That is enough for active players, new players, retention, session length and the audience pages. The rest is up to you.

## What to report

| You want to know                | Report                                                | Call                                                                  |
| ------------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------- |
| Where players get stuck or quit | A stage starting, completing or failing, with a score | `progress("level-3", "start")`, `"complete"`, `"fail"`                |
| What is used                    | A custom event, with an optional number               | `design("shop:open")`                                                 |
| What earns money                | A purchase with its price and currency                | `purchase("coin_pack", 1.99, "USD")`                                  |
| Whether the economy balances    | Currency earned and spent, with the source or sink    | `earn("coins", 50, "level_reward")`, `spend("coins", 200, "powerup")` |
| What ads earn                   | An ad shown, clicked or rewarded                      | `ad("level_end", "show", { network: "admob", revenue: 0.01 })`        |
| What breaks                     | An error with a severity and a stack                  | `error("Boss fight crashed", "critical", { stage: 3 }, err.stack)`    |

Use the typed calls where one fits. A purchase sent as `purchase` shows up in revenue, ARPDAU and best sellers. The same
purchase sent as a custom event does not.

## Stages

A stage is a named step of your game's progression: a level, a boss, a tutorial step. Name them so they sort, for
example `level-01` to `level-12`, not `level-1` and `level-10` next to each other. The stage funnel counts stages in the
order the game reports them.

Report `start` when the stage begins, `complete` when it is won and `fail` when it is lost. Send a score or a time as the
value if there is one.

## Names

A name is 1 to 64 characters from letters, digits and `_ . : / -`. No spaces. The SDK drops an event whose name breaks the
rule and prints a warning to the console, so check the console in your first test run.

A good habit is `area:action`: `shop:open`, `shop:buy`, `settings:music_off`, `tutorial:complete`. A prefix also lets you
look at a family in one go: end a name with `*` in a segment, a funnel or the feature matrix.

Do not put values in names. `level-3:score-1200` is a new event for every score. Put the score in the value and the
level in the stage.

## Fields

A field is a named value on an event: `hero: "mage"`, `stage: 3`, `boss: false`. An event carries up to 16. A value is
text, a finite number or true/false, and text is cut to 100 characters. Fields let you split revenue by hero or fails by
difficulty. See [Event fields](/docs/event-fields/).

Send what you will want to split by. Do not send what you will never use, because it costs writes.

## Do not send

- Names, email addresses or anything that identifies a person. Maywind stores no IP address and no user agent, so keep
  personal data out of field values and error text too.
- Free text typed by players.
- A value that is different for every event, as a name or a field name.

## Before you ship

1. Run the game and open the Setup page's Health card. Every event type you meant to send should be on the checklist.
2. Look at the event inspector. Names, statuses and fields should read the way you planned.
3. Check "Turned away, last 7 days". It lists every batch Maywind refused and why.
4. Choose the version string you will bump with each release. Retention, errors and experiments all split by it.

The [Designing your events](/guides/designing-your-events/) guide walks through this on the demo game.
