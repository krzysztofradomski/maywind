---

title: Remote config
description: Named settings a game downloads at launch, published as numbered versions you can restore, with a safe way to read them in the game.
section: Live ops
order: 1
---

**Remote config** is a set of named settings that a game downloads at launch. Change a number on the **Config** page and
players get it on their next launch, with no new build. A game left open gets it when its player comes back after more than
5 minutes away.

## What goes in it

Keys and values. A key follows the event-name rule: letters, digits and `_ . : / -`, up to 64 characters. Values are numbers,
text, true/false or JSON. The whole config is at most 32 KB.

The demo game's config:

| Key                     | Value                       |
| ----------------------- | --------------------------- |
| `level6_wind_speed`     | 1                           |
| `daily_reward_coins`    | 150                         |
| `shop_discount_percent` | 0                           |
| `show_revive_ad`        | true                        |
| `welcome_message`       | "Good flying weather today" |

Good candidates are difficulty numbers, rewards, prices, discounts, a message of the day, and switches that turn a feature
on or off.

## Reading it in the game

```ts
const speed = maywind.config("level6_wind_speed", 1); // always give a fallback
maywind.onConfig(() => applySettings()); // fresh values arrived: apply them
```

`onConfig` also runs when a player comes back after more than 5 minutes, in the middle of whatever the game was doing. If a
value must not change there, read it once, where a level starts for example.

The fallback is what the game uses before the first download and when a key is missing. Config is cached on the device, so
the last known values work offline. A player who [opted out](/docs/privacy-and-opt-out/#opt-out) downloads nothing, so their
game keeps the last known values until they opt back in.

The download is `GET /v1/c?k=<key>&i=<install>&p=<platform>&r=<runtime>&v=<version>`. The SDKs make this call for you. The
Worker answers with the base values, the values of every [rule](/docs/live-ops/rules/) the player is in, and their
experiment variant.

## Versions

Each publish makes a numbered **version**, with an optional note of up to 200 characters. The Config page shows the history
of the last 20 and lets you restore one. A restore publishes the old values as a new version.

A publish is **version-guarded**: it names the version it was made against. If someone else published in the meantime, the
publish is refused with "Someone else published at the same moment", and nothing is overwritten. Read the config again and
retry. The same guard protects publishes made by the agent and by MCP clients.

The live copy that games download sits in the key store. It is written together with the new version, and the daily review
writes it again if the copy ever falls behind.

## Through the API and MCP

- `GET /api/games/{game}/config` reads it. `PUT /api/games/{game}/config` publishes, with the version you read.
- The MCP tools `get_game_config` and `update_game_config` do the same. The second takes the version you read.

See the [REST API reference](/docs/api/).

## Good habits

- Always pass a fallback in `config()`. A game must run if the download never comes.
- Name keys for what they do, and prefix them by feature: `level6_wind_speed`, `shop_discount_percent`.
- Write a note on each publish. It is the history you will read when something changes.
- Test a risky change as an [experiment](/docs/live-ops/experiments/) first.
