---

title: Players
description: The Players page shows what one player did, session by session and step by step, from an error's stack or an install id.
section: Analysis
order: 8
---

Numbers say that players stop at level 6. The **Players** page shows one of them doing it: every event of a session in the
order it happened, with the time since the session started.

## Three ways to a player

- **From an error.** On the Errors page, **What this player did** next to a stack opens the player who hit it, so you see
  what led up to it.
- **From the list.** The page lists the players in the game's latest 2,000 events, the last seen first, at most 50.
- **From an install id.** Show `installId()` somewhere in your game, such as the settings screen. A player who reports a
  problem can send it, and you paste it here.

## What it shows

- When the player was first seen, and on which platform, runtime and version. The country and, for web players, the
  [source](/docs/plan-events/), when known.
- Each session, the newest first: when it started, how long it ran, its version and platform, and its errors.
- Each step: stages started and finished, purchases, currency, custom events with their number and fields,
  [measurements](/docs/measurements/) in grey, and errors with their stacks.

It holds the player's latest 1,000 events. The [Data page](/docs/data/exports/) downloads the older ones.

## Who may see it

Editors and above. Viewers and share links can't open it, and an error's stacks don't name the player for them. A player here
is a random install id: Maywind can't say who it is. See [Privacy and opt-out](/docs/privacy-and-opt-out/).

## In the API

- `GET /api/games/{game}/recent-installs` lists the players seen last.
- `GET /api/games/{game}/installs/{install}` answers `{ install, sessions, more }`.

Both need a token that may `analyse`. See the [API reference](/docs/api/).
