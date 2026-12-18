---

title: Rules and rollouts
description: Lay different config values over the base for an audience, up to a percent of its installs, with a rollout that stays stable as it grows.
section: Live ops
order: 2
---

A **config rule** is a set of config values laid over the base values for the installs in its audience, up to its rollout. It
is the way to give iOS a different reward, to try a change on 10% of installs, or to hold a feature back from old versions.

## Parts of a rule

A config has base values and, on top, **up to 20 rules**. Each rule has:

- an **audience**: who it applies to
- a **rollout percent**: a whole number from 0 to 100
- **values**: the keys it sets

## The audience

The audience is up to 10 conditions on **platform, runtime, version or country**, matching all or any of them. Each says the value
is, or is not, one of a list. A version can also be at least, or below, one you name. Or it is a saved
[segment](/docs/analysis/segments/). No audience means everyone.

## The rollout

The rollout is a whole percent of the audience's installs, chosen by a stable hash of the install. The same installs stay in
as the percent grows. At 10%, the same tenth of installs get the rule today and tomorrow. At 20%, they are still in, and
another tenth joins.

At 100%, the rule applies to the whole audience. At 0%, to nobody, which is a way to prepare a rule before using it.

## How rules combine

An install gets the base values, with the values of **every rule it is in**, applied in order. A later rule wins a key that two
rules both set. Order matters, and the Config page lets you change it.

Rules are published with the values, as one version. Publishing values alone keeps the current rules.

## An example

Base: `daily_reward_coins` is 100. Add:

1. A rule for the audience "platform is ios" at 100%: `daily_reward_coins` is 150.
2. A rule for the audience "version is 1.1.1" at 50%: `daily_reward_coins` is 200.

An iOS install on 1.1.1 that falls in the 50% gets 200, because the later rule wins. An iOS install on 1.0.1 gets 150. An
Android install gets 100.

## Rules made by experiments

When you roll out a winning experiment variant to a share of players, it becomes a rule named `exp:<id>`, with the test's
audience. At 100% its values join the base values instead and need no rule. See [Experiments](/docs/live-ops/experiments/).

A config that already has 20 rules refuses another. Remove one, or roll out to 100%, which needs no rule.

## Through the API and MCP

Agents read rules with `get_game_config` and replace them with `update_game_config` (`rules`).
