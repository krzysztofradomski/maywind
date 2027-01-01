---

title: Offline and queues
description: How the SDKs queue events, retry when offline, resend safely and keep remote config working without a network.
section: SDKs
order: 3
---

A game cannot count on a network. The SDKs save events first and send them when they can.

## The queue

- Events go into a queue saved on the device: `localStorage` in a browser, files in the app's data folder in a native game.
- The queue keeps up to {{fact:max_queue}} events and {{fact:max_queue_bytes}} bytes. When it is full, the oldest events go first.
- Events are sent every 10 seconds, and when the page is hidden or closed. A native game also sends when it pauses and, except in Godot, when it quits.
- A batch holds one session and one version, up to {{fact:max_events}} events and about {{fact:max_batch_bytes}} bytes of JSON.

## When sending fails

- **Offline, a server error (5xx) or a rate limit (429):** the batch stays in the queue and is tried again. Each failure
  doubles the wait, from 10 seconds to at most 5 minutes, until a send works. A `flush()` from the game, and the send when the
  game goes to the background, don't wait.
- **A refusal (4xx):** the SDK drops that batch and logs the reason once, because trying again would fail the same way. The
  Health card on the Setup page shows what was refused and why.

The SDK also checks each event before it queues it, using the same rule as the Worker. An event the server would refuse (a
zero or negative `earn`, a currency that is not three letters, an empty error message, a name with spaces) is dropped with
a console warning, so it cannot take the rest of its batch with it.

## Resent batches add nothing

Each event has a number within its session, `n`. The Worker stores an event with the same install, session and number
once. If a response is lost and the batch is sent again, nothing is counted twice. Every process, tab and window has its
own session, so two of them never collide.

## Old events

The Worker accepts events with a time up to 30 days old. A phone that was offline for a week still delivers its week.

Events that arrive after their day was exported to your bucket are not in the export. The Data page's download has them.
See [Exports](/docs/data/exports/).

## Remote config offline

Config is cached on the device. The last known values work offline, and `config("key", fallback)` always returns something.
When fresh values arrive, `onConfig` runs. The SDK asks for them at launch, and when a player comes back after more than 5
minutes.

## Known limit

Two browser tabs of one game share one saved queue, and each overwrites the other's copy of it. An event that one tab queued
but had not yet sent can be lost. Native SDKs write their queue on each flush tick, on pause and on shutdown, and right
after `error()`, so a crash loses at most one flush interval of ordinary events. Errors are kept.

When a Godot game quits, the SDK saves the queue without sending it, and sends it at the next launch.
