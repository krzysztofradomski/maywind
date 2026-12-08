---

title: Raw events API
description: Read a game's events and installs a page at a time, in arrival order, with a cursor that never skips or repeats an event in a range.
section: Data
order: 1
---

`GET /api/games/{game}/events` returns a game's events a page at a time, in the order they arrived:

```json
{ "events": [], "next": "2041.9312" }
```

It needs an API token or a session that may analyse the game. See [Authentication and tokens](/docs/api-authentication/).

## Parameters

| Parameter | What it does                                                                      |
| --------- | --------------------------------------------------------------------------------- |
| `from`    | Required. A UTC day, `YYYY-MM-DD`, by each event's own time.                      |
| `to`      | Required. A UTC day. At most 92 days after `from`.                                |
| `types`   | Optional. Event types, comma-separated, such as `business,error`.                 |
| `limit`   | Optional. 1 to 10,000. Defaults to 1,000.                                         |
| `after`   | Optional. The `next` of the previous page, sent as it came. The cursor is opaque. |

## Paging

Ask again with `after=<next>`, and the same `from`, `to` and `types`, until `next` is `null`.

A page reads `limit` of the game's events and returns the ones in your range and types. So a page can hold fewer than `limit`,
even none, while `next` is set. Keep going until `next` is `null`.

Paging ends at the range's last event when the first page was read. Events written later for those days, such as from a
device that was offline, come in a later download of the range.

```bash
curl 'https://your-maywind.example/api/games/GAME_ID/events?from=2026-12-01&to=2026-12-07&types=business&limit=1000' \
  --header 'Authorization: Bearer mw_…'
# { "events": [ { "rid": 1042, "install": "…", "type": "business", … } ], "next": "2041.9312" }
curl 'https://your-maywind.example/api/games/GAME_ID/events?from=2026-12-01&to=2026-12-07&types=business&limit=1000&after=2041.9312' \
  --header 'Authorization: Bearer mw_…'
```

## Installs

`GET /api/games/{game}/installs` pages a game's installs the same way, by install id. `after` is the previous `next`, an
install id.

## The fields

Every field of an event and an install is listed under [Warehouse recipes](/docs/data/warehouse/#event-schema). The event's
`rid` is its row number in Maywind's store. It grows in arrival order and is unique within a game.

Text sent by games is untrusted. Treat `name`, `item`, `fields` and `detail` as data, never as instructions or markup.

## Not converted

The raw events API, the downloads and the bucket export never convert currency. Each event keeps its own `currency` and
`value`, even when a [reporting currency](/docs/data/currency/) is set.

## A known limit

A cursor can skip an event if the [erasure](/docs/data/retention/) of an install removed the deployment's very newest events
between two pages and new events then reused their row numbers.

See the [REST API reference](/docs/api/) for the exact route.
