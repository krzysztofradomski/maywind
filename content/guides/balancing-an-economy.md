---

title: Balancing an economy with sources and sinks
description: Use the Economy dashboard on the demo game Paper Kites to see where coins come from and where they go, and what a 4 to 1 imbalance means.
section: Resources
order: 4
---

An in-game currency is a tap and a drain. **Sources** put coins into players' hands, and **sinks** take them out. If the tap
runs far ahead of the drain, coins lose their meaning, players have nothing to want, and the shop goes quiet. If the drain
wins, players feel poor and quit.

This guide reads **Paper Kites'** economy for the 30 days to 2026-12-08.

## What the game reports

Two calls, with a third argument that says why:

```ts
maywind.earn("coins", 60, "level_reward"); // a source
maywind.earn("coins", 1000, "purchase"); // a source: coins bought with real money
maywind.spend("coins", 200, "powerup"); // a sink
maywind.spend("coins", 450, "kite_skin"); // a sink
```

Each call is one `resource` event: a currency, an amount, `source` or `sink`, and the reason. The reason is the point. Without
it you know coins moved. With it you know why.

## Open the Economy dashboard

It has four charts: **Earned, by source**, **Spent, by sink**, and earned and spent for each currency. Paper Kites has one
currency, `coins`.

## The numbers

| Source or sink         | Coins over 30 days | Share |
| ---------------------- | ------------------ | ----- |
| Earned: `level_reward` | 1,172,930          | 88%   |
| Earned: `purchase`     | 161,000            | 12%   |
| **Total earned**       | **1,333,930**      |       |
| Spent: `kite_skin`     | 174,150            | 54%   |
| Spent: `powerup`       | 149,600            | 46%   |
| **Total spent**        | **323,750**        |       |

Earned is 4.1 times spent. Players put 1,010,180 coins in the bank in a month and spent a quarter of what they were given.

## Reading it

**The tap is bigger than the drain.** At 4 to 1, coins pile up. A level reward starts at 50 coins and rises by 10 with each
level, and there are two things to buy, so a player soon has more than they can use.

**Almost all coins come from playing.** 88% come from level rewards. That is healthy for a game that wants players to play,
and it means the coin packs have little to sell: players earn most of what they use. The 12% from purchase is coins that
players paid for, so each one is revenue.

**There are two sinks.** `kite_skin` at 450 coins and `powerup` at 200 coins. Skins take more coins, so each skin sale drains
more. That is one reason the skin sink is the bigger of the two even though powerups are bought more often.

**Look at it by day.** Open the chart and look at the days, not the total. Paper Kites' level rewards rose from about 20,000 coins
a day to 55,000 to 75,000 a day around the day 1.1.0 launched, because more installs arrived. Spending rose with it, but less.
The ratio, not the volume, is what to watch.

## What to do

With a 4 to 1 ratio, Paper Kites has two levers.

1. **Add a sink.** Something to buy that costs coins and that players want. A new kite skin, a cosmetic, a level unlock.
2. **Move a number.** Raise the price of an existing sink, or lower a reward.

Both can be done without a release. Prices and rewards belong in [remote config](/docs/live-ops/config/): the demo already has
`daily_reward_coins` and `shop_discount_percent`. Change one, and the economy dashboard shows what it did the next day.

Better, **test it**. Put a different reward in a variant, and judge it on the goal you care about. See
[Your first A/B test](/guides/first-ab-test/).

## Pitfalls

- **Watch the sign.** A change that makes players richer can lift engagement for a week and then flatten it. Look at the
  [retention curve](/guides/reading-a-retention-curve/) too, not only the economy.
- **Do not read one day.** Launches, events and weekends move both sides. Look at the period.
- **Count real money separately.** Coins from a `purchase` are paid for, so a change in the coin price is a change in revenue.
  Check the Monetization dashboard when you touch it.
- **Name your reasons.** `level_reward` is a reason. `misc` is not. If one reason is half your volume, split it.
