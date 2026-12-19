---

title: Live ops overview
description: Change a number in the admin and players get it on their next launch: remote config, rules and rollouts, experiments, and automatic actions.
section: Live ops
order: 0
---

Live ops is changing the game after it shipped, without a new build. Maywind gives you three tools for it, and they share
one config.

- **Remote config** holds named settings the game downloads at launch.
- **Rules** lay different values over the base for some players, up to a percent.
- **Experiments** split players into variants that get different values, and say which variant won.

The game side is two calls:

```ts
const speed = maywind.config("level6_wind_speed", 1); // the live value, or the fallback
maywind.onConfig(() => applySettings()); // called when fresh values arrive
```

## In this section

- [x] [Remote config](/docs/live-ops/config/): base values, versions and history
- [x] [Rules and rollouts](/docs/live-ops/rules/): audiences, percents and order
- [x] [Experiments](/docs/live-ops/experiments/): plan, read, roll out
- [x] [Automatic actions](/docs/live-ops/automatic-actions/): what the daily review tells you, and what it leaves to you

## Who can do what

A viewer reads config and results. An editor, admin or owner publishes config and manages experiments. See
[Members and roles](/docs/members/).

Agents can read and change it too. The MCP tools `get_game_config`, `update_game_config` and `get_experiment` do. The
[agent](/docs/ai/agent/) in the admin proposes changes and a person applies them.
