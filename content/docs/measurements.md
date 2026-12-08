---

title: Measurements
description: The numbers the SDK takes by itself: load time, responsiveness, frame rate, boot time and memory, and how to read them.
section: Events
order: 3
---

A **measurement** is a number the SDK takes by itself, with no call from your game. It is sent as a `perf` event, with the
measurement's name and a value.

## In the browser

The TypeScript SDK records how fast the game loaded, how it responded and how smoothly it ran. It sends them when the page is
hidden.

| Name          | What it is               | Unit |
| ------------- | ------------------------ | ---- |
| `ttfb`        | Time to first byte       | ms   |
| `fcp`         | First contentful paint   | ms   |
| `lcp`         | Largest contentful paint | ms   |
| `load`        | Page load                | ms   |
| `inp`         | Interaction delay        | ms   |
| `cls`         | Layout shift             | none |
| `fps`         | Frame rate               | fps  |
| `slow_frames` | Share of slow frames     | %    |

A browser that cannot measure one of them sends the rest. Turn all of it off with `init({ ..., performance: false })`.

## Boot time

`boot` is the time from `init` to `playable()`, in milliseconds. Call `playable()` once the game can be played. It covers
native and engine games that have no page load. It is sent once per session.

## Memory

`memory_mb` is the memory a game was using when it measured itself.

- The native SDKs send it. Swift reads it from the OS. Rust samples it on Linux and Android. In Godot it is Godot's own
  allocations in debug builds, and reads 0 in a release export, so release games call `memory(mb)` themselves.
- Call `memory(mb)` occasionally, for example once per level, not every frame.
- The TypeScript SDK has `playable()` and no `memory`.

## Native frame rate

The native SDKs measure frame rate and the share of slow frames (frames over 50 ms), with the same names. Rust and C++ games
call `frame()` once per frame. Swift measures it by itself on iOS, tvOS and visionOS. Godot counts frames from its own node.
There are no load timings, because there is no page load.

## Reading them

Timings are reported as the **75th percentile**: three in four sessions were at least that fast. Frame rate is an
average while the game was on screen. They appear on the Performance dashboard, by platform and by version.

- Look at `lcp` and `inp` by platform to find the platform that is slow.
- Look at `fps` by version after a release. A release that drops frame rate shows as a step at the day it shipped.
- Look at `boot` and `memory_mb` for engine games.

The [Metrics reference](/docs/metrics/) defines each one, and [Web performance for games](/guides/web-performance-for-games/)
shows how to use them on the demo game.
