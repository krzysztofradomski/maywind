---

title: Web games and itch.io
description: Add Maywind to a browser game with one dependency-free TypeScript file, about 8 KB compressed. Errors and load times are captured for you.
section: Solutions
order: 1
---

For games that run in a browser, on your own site or on itch.io, use the TypeScript SDK. It is one file with no
dependencies, about 8 KB compressed, and it is the reference the other SDKs follow.

## Add it

Download [`maywind.js`]({{fact:repository}}/releases/latest/download/maywind.js) (and [`maywind.d.ts`]({{fact:repository}}/releases/latest/download/maywind.d.ts) for the
types) from the newest [SDK release]({{fact:repository}}/releases/latest) on GitHub. Your admin's Setup page has the same file. Then start it once:

```ts
import * as maywind from "./maywind.js";

maywind.init({
	key: "pk_...", // the game's public key
	version: "1.0.0", // your game version
	endpoint: "https://your-maywind.example", // where you deployed Maywind
});

maywind.progress("level-3", "complete", score);
maywind.design("shop:open");
const speed = maywind.config("level6_wind_speed", 1); // remote config, with a fallback
maywind.playable(); // call once the game can be played
```

Choose the event address once. Every shipped build sends to it, so it is permanent. Avoid `analytics`, `telemetry` and
`track` in the hostname, because ad blockers drop requests that contain them.

## What is detected for you

- **The platform and where it runs.** The OS (`windows`, `macos`, `linux`, `ios`, `android` and so on) and `browser`
  or `app`. Only those words are sent, never the user agent. An iPad's Safari counts as `ios`.
- **Where players come from.** One word from the first visit: the link's `utm_source`, else the site that linked to your
  game, else direct. The Audience dashboard compares the sources by day 1 retention and revenue.
- **Bots.** Crawlers and headless browsers send nothing, so they don't count as players. Pass `automated: true` to have
  your own browser tests send.
- **Errors.** Uncaught errors and unhandled promise rejections are reported with their stack, at most 10 a minute.
  Turn this off with `errors: false`.
- **Performance.** Time to first byte, first and largest contentful paint, page load, interaction delay, layout shift,
  frame rate and the share of slow frames. They appear on the Performance dashboard. Turn this off with
  `performance: false`.
- **Sessions.** A session starts on `init` and again after more than 5 minutes in the background.
- **Offline play.** Events wait in `localStorage` and are retried, up to 500, and the last remote config is cached.

## Privacy

Players can opt out from inside your game with `maywind.optOut(true)`. It stops sending and deletes what was queued, and
it is remembered. Show `installId()` on a settings screen so a player can ask you to erase their data.

## Keep reading

- [SDK docs](/docs/sdks/) and the [event format](/docs/events/)
- [Privacy and opt-out](/docs/privacy-and-opt-out/)
- [Mobile](/solutions/mobile/), [PC and Steam](/solutions/pc-steam/) and [native engines](/solutions/native/)
- [Live demo](https://demo.maywind.app)
