---

title: Designing your events
description: Decide what a game reports, with the events, names and fields of the demo game Paper Kites, and the questions each one answers.
section: Resources
order: 1
---

Start from the questions, then work out the events. This guide does it for **Paper Kites**, the demo game: a level-based
kite game with coins, a shop, ads and 12 levels. The numbers below are from its last 30 days, to 2026-12-08. Load the same game with
`pnpm run dev`, and open its screens as you read.

If you have not read [Plan your events](/docs/plan-events/), it has the rules. This guide shows them at work.

## 1. Write the questions

For Paper Kites, these:

1. Where do players stop playing?
2. Do the players who pay come from somewhere in particular?
3. Does the coin economy balance?
4. Is a release hurting anything?
5. Which features get used?

Each question needs one kind of event. Without a question, an event is noise.

## 2. Map each question to an event

| Question               | What Paper Kites sends                                                          | Where you read it                       |
| ---------------------- | ------------------------------------------------------------------------------- | --------------------------------------- |
| Where do players stop? | `progress` with a stage name and `start`, `complete` or `fail`                  | Progression dashboard, the stage funnel |
| Who pays, and why?     | `purchase` with a price, a currency, the item and where it was bought           | Monetization dashboard                  |
| Does the economy hold? | `earn` and `spend` for coins, with the source or sink                           | Economy dashboard                       |
| Is a release hurting?  | The game version (set once, in `init`), `error`, and the automatic measurements | Quality and Performance dashboards      |
| What is used?          | `design` events: `shop:open`, `shop:buy`, `settings:music_off`, `ui:share`      | Custom events dashboard, feature matrix |

## 3. Name the stages so they sort

Paper Kites has 12 levels, named `level-01` to `level-12`:

```ts
maywind.progress("level-06", "start");
maywind.progress("level-06", "complete", 1977); // the score
maywind.progress("level-06", "fail", 140);
```

The zero in `level-01` is not decoration. The stage funnel lists stages in the order the game reports them, and anything you
sort by name, such as a table or a breakdown, puts `level-10` before `level-2` otherwise.

Use `start`, `complete` and `fail` for every stage, and give a score if there is one. From these three Maywind works out
attempts, fails, win rate and the share of installs that never got to the next stage. See
[Finding where players quit](/guides/finding-where-players-quit/).

## 4. Name custom events as area:action

```ts
maywind.design("tutorial:complete"); // or "tutorial:skip"
maywind.design("shop:open");
maywind.design("shop:buy", cost);
maywind.design("settings:music_off");
maywind.design("ui:share");
```

The prefix does two jobs. It groups: in a segment, a funnel or the feature matrix, `shop:*` is every shop event. And it
reads: nobody has to guess what `shop:buy` is.

`shop:buy` carries a number, the coin cost. The number is the event's **value**, so the Custom events dashboard can chart its
sum and average, and you can look at the **distribution** of what players spend.

## 5. Use the typed calls for money

```ts
maywind.purchase("coin_pack_small", 1.99, "USD");
maywind.earn("coins", 50, "level_reward");
maywind.spend("coins", 200, "powerup");
```

Paper Kites sends a purchase as a `purchase`, not as a custom event. The reason is what you get back:

- Revenue, ARPDAU, ARPPU, paying installs and best sellers all read `purchase`.
- The currency is kept, so a [reporting currency](/docs/data/currency/) can convert it later.

In 30 days the demo game earned 525.63 USD from 95 paying installs, from four products: `starter_bundle` (154.69), `coin_pack_large`
(149.85), `coin_pack_small` (141.29) and `remove_ads` (79.80).

For the economy, the third argument, the **source or sink**, is the point. Paper Kites sends `level_reward` and `purchase` as
sources, and `powerup` and `kite_skin` as sinks. Without them you would know coins moved, not why. See
[Balancing an economy](/guides/balancing-an-economy/).

## 6. Add fields for what you will split by

Paper Kites has four heroes (`kiya`, `tomo`, `wren`, `oku`) and a difficulty that grows with the level. It sends both as fields
on purchases and custom events:

```ts
maywind.purchase("coin_pack_small", 1.99, "USD", "shop", { hero: "wren", difficulty: "normal" });
```

Now revenue can be split by hero without a new event. In the demo, `wren` brought 161.55 of the 30 days' revenue, then `kiya`
with 130.67, `tomo` 120.68 and `oku` 112.73. Split a chart by an event field on [Explore](/docs/analysis/explore/).

Each event carries up to 16 fields, and text is cut to 100 characters. Send the ones you will split by, and nothing else.

## 7. Report where a purchase was made

A purchase also takes an **item**, the place it was bought. Paper Kites sends `shop` for a purchase in the shop and
`level_fail` for one offered after a failed level. The Monetization dashboard's "Revenue by where it was bought" chart shows
463.80 from the shop and 61.83 from the fail screen, which is 12% of revenue from a screen that only shows when a player
has just lost.

## 8. Let the SDK take the rest

Paper Kites does not send:

- sessions: `init` and the SDK's 5-minute background rule do it
- the platform and the runtime
- the country
- load time, response time and frame rate
- uncaught errors in the browser

Boot time is the one measurement the game triggers, once the first level can be played:

```ts
maywind.playable();
```

## 9. Check before you ship

Run the game against a local deployment, then:

1. Open the **Setup** page's Health card. Every type you meant to send should be on the checklist: events, sessions, progress,
   purchases and errors.
2. Read the event inspector. Names, statuses and fields should read the way you planned.
3. Look at "Turned away, last 7 days". An event the server refuses is listed with a sentence on how to fix it.
4. Check the console. The SDK warns about every event it drops.

## What not to send

- A value inside a name, such as `score-1200`.
- Anything that identifies a person.
- Everything. Every event is a row written. Send the ones that answer a question.

Next: [Finding where players quit](/guides/finding-where-players-quit/) uses the progress events you just designed.
