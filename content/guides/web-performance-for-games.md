---

title: Web performance for games
description: Read load time, responsiveness, frame rate, boot time and memory on the demo game Paper Kites, and find the platform and release that made it slow.
section: Resources
order: 6
---

A game that loads slowly or stutters loses players before any of your design matters. Maywind's SDK measures this by itself in
the browser, and the native SDKs send frame rate, boot time and memory. This guide reads those numbers on **Paper Kites** for
the 30 days to 2026-12-08.

## What is measured

- **Load:** time to first byte (`ttfb`), first contentful paint (`fcp`), largest contentful paint (`lcp`), page load (`load`).
- **Response:** interaction delay (`inp`) and layout shift (`cls`).
- **Smoothness:** frame rate (`fps`) and the share of frames slower than 50 ms (`slow_frames`).
- **Boot time:** `boot`, from `init` to the `playable()` call, for engine games with no page load.
- **Memory:** `memory_mb`, as the game measures itself.

Timings are the 75th percentile. Three in four sessions were at least that fast. They are sent when the page is hidden, and
turned off with `performance: false`. See [Measurements](/docs/measurements/).

The one call the game makes is:

```ts
maywind.playable(); // once the first level can be played
```

## Open the Performance dashboard

It charts each of them over time, by platform and by version. Start with the numbers that map to what a player feels.

### Load: is it fast enough?

In Paper Kites, largest contentful paint averaged about 2.8 s for browser installs and 2.7 s for app installs. The metric's
definition in Maywind says under 2.5 s is good and over 4 s is poor. So the game sits just above good.

Split by platform and Android stands out, at an average daily 75th percentile of about 3.5 s. Windows, macOS, iOS and Linux are
between 2.4 and 2.8 s.

### Response: does a tap land at once?

Interaction delay follows the same shape: 274 ms on Android against 173 to 217 ms on the other platforms. Under 200 ms feels
instant and over 500 ms feels broken. Android is in between: not broken, not crisp.

### Frame rate: does it run smoothly?

Frame rate is the average while the game was on screen. 60 is smooth on most displays, and under 30 feels choppy. By platform,
Paper Kites runs at 52 to 53 on desktop, 48 on Android and 46 on iOS. iOS is lower than it should be. That is the next
thing to look at.

## Find the release that caused it

Split frame rate by **version**, for iOS only:

| Version | Frame rate on iOS | Slow frames on iOS |
| ------- | ----------------- | ------------------ |
| 1.0.1   | 52.4              | 5.1%               |
| 1.1.0   | **29.7**          | **20.2%**          |
| 1.1.1   | 52.4              | 5.0%               |

That is a release-shaped hole. Version 1.1.0 on iOS ran at 30 frames a second, with one frame in five stuttering. Version 1.1.1
fixed it. All platforms together, 1.1.0 was 44.1 against 51 to 52 for the versions around it, and the iOS drop is why.

It was not only slow. The Errors page shows the same story. 161 errors of `WebGL: CONTEXT_LOST_WEBGL: loseContext: context lost`,
from 127 installs, all on iOS, all on 1.1.0, first seen 2026-11-18 and last seen 2026-11-25. The graphics context was being lost.
That is [one error group](/docs/analysis/errors/), resolved in 1.1.1 with the note "the context is recreated after it is lost".

Two charts told the same story from different sides: a performance chart that said "slow", and an error group that said "why".
Look at both when you release.

## Memory and boot time

- **Memory** averaged 507 MB on Android and 358 to 415 MB elsewhere. A memory chart that climbs from one version to the next
  usually means a leak or heavier assets. In Paper Kites it was 429 MB on 1.1.0 and 415 MB on 1.1.1.
- **Boot time** averaged about 5.0 s on Android and 3.6 to 4.2 s elsewhere. Over 30 days it was a little lower on 1.1.1
  (4.1 s) than on 1.0.1 (4.4 s).

Native and engine games send boot time through `playable()`, and memory through `memory(mb)` or by themselves. In a Godot
release export, call `memory(mb)` yourself.

## Make it a habit

1. After each release, open the Performance dashboard and split frame rate and LCP by version.
2. Set a [`change` alert](/docs/notifications/alerts/) on a metric you care about, so a bad release tells you.
3. Look at the slowest platform, not only the average.
4. Fix, ship, and watch the same chart go back.

## Fixing what you find

- **Slow load on one platform.** Look at what that platform downloads first. A big asset bundle is the usual cause. Load the
  first level, then the rest.
- **Slow first byte.** `ttfb` is hosting and network, not game code.
- **Poor frame rate in one version.** Compare what changed in that version. Diff the renderer, the shaders and the asset sizes.
- **High interaction delay.** Long tasks on the main thread. Split the work across frames.

Maywind tells you where. It does not profile the game: use your browser's tools for the why.
