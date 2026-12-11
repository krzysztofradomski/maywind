---

title: Launching on itch.io with Maywind
description: Add Maywind to a web game, upload it to itch.io as an HTML game, check the first events arrive, and watch the launch on the Live page.
section: Resources
order: 7
---

An HTML game on itch.io is a web game in an iframe. Maywind's TypeScript SDK is built for it. This guide takes a web game from a
local build to a launch you can watch.

You need a deployed Maywind with a game added. See the [Quickstart](/docs/quickstart/).

## 1. Choose the event address first

Every build you upload sends events to one address, and it is permanent. Decide it now.

- Use your Worker's address, or a hostname of your own such as `in.example.com`.
- Keep `analytics`, `telemetry` and `track` out of it. Ad blockers drop requests that contain them.
- itch.io says that requests from a game to other domains must use HTTPS. Cloudflare hostnames do.

Maywind answers games on any origin, so a game running on itch.io's domain can post events to it.

## 2. Add the SDK

Download [`maywind.js`]({{fact:repository}}/releases/latest/download/maywind.js) from the newest [SDK release]({{fact:repository}}/releases/latest) into your project, and start it as early as you can:

```ts
import * as maywind from "./maywind.js";

maywind.init({
	key: "pk_...", // the game's key, public
	version: "1.0.0", // bump this with every upload
	endpoint: "https://in.example.com",
});
```

Use a relative path for the import. itch.io serves your game from a subdirectory, so absolute paths starting with `/` fail
there.

Then add the calls from [Plan your events](/docs/plan-events/): stages with `progress`, `design` events for what players use, and
a `purchase` or an `ad` if you have one. And one more:

```ts
maywind.playable(); // once the first level can be played
```

That sends boot time: how long from the start to a game a player can use.

## 3. Mark the store

itch.io is a **store**, not a platform. Maywind's platform is the player's operating system, and the runtime for a web game is
`browser`. If the same game ships on Steam or the App Store too, tell them apart yourself with a field on an event that every
session has:

```ts
maywind.design("session:store", undefined, { store: "itch" });
```

Then narrow charts to installs that did that event, with a [segment](/docs/analysis/segments/), and compare them.

## 4. Handle opt-out

Give players a switch, and say so on your page:

```ts
maywind.optOut(true);
```

Maywind stores no IP address and no user agent. See [Privacy and opt-out](/docs/privacy-and-opt-out/).

If a browser blocks storage inside the iframe, the SDK carries on without saving anything. It cannot then remember the install id
or its queue between visits, so a returning player may be counted as a new install. Check the numbers after launch.

## 5. Build and upload

1. Build the game so that `index.html` is at the root of a folder, with relative paths to the rest.
2. Zip the folder. itch.io takes a ZIP with an `index.html` entry point, at most 1,000 files and 500 MB extracted, with file names
   that are case-sensitive.
3. On your itch.io project, choose **HTML** as the kind, and upload the ZIP.
4. Choose how it opens: embedded in the page at a size you set, or fullscreen on click. A fullscreen game must adapt to the size
   it is given.

Keep the page restricted or a draft for the first test.

## 6. Check the first events

Open the game on itch.io as a visitor, play a level, then open the game's **Setup** page in Maywind. The **Health** card should
show:

- events and sessions arriving, with the time they were last seen
- progress events, and purchases or ads if you send them
- the SDK as `ts/…` and your version

Look at "Turned away, last 7 days". A refused batch is listed there with the reason. A wrong key or a version string with spaces
are the usual causes.

Then open the game's **Live** page. You should appear as an install, with the platform as your operating system and the runtime as
`browser`.

## 7. Launch, and watch

On the day, keep two pages open.

**Live** shows events as they arrive. Watch the first sessions come in and the first errors.

**Overview** says in sentences what changed. After a day it has findings.

Then work down:

1. **Quality.** The browser SDK reports uncaught errors by itself. Look for a group that is new in this version.
2. **Performance.** Load time and frame rate by platform. A web game on a phone is the slow case. See
   [Web performance for games](/guides/web-performance-for-games/).
3. **Progression.** Where players quit. See [Finding where players quit](/guides/finding-where-players-quit/).
4. **Retention.** Day 1 for browser installs. In Paper Kites, browser installs came back less than installed ones. See
   [Reading a retention curve](/guides/reading-a-retention-curve/).

Set up two alerts before launch so you hear about problems without looking: `quiet` for no events for a few hours, and
`new_error`. See [Alerts](/docs/notifications/alerts/). Send them to Slack or Discord, or to email if you have turned Email Service
on.

## 8. Ship fixes

Each upload to itch.io is a new build, and it replaces the old one for everyone who loads it.

- Bump `version` every time. Errors, retention and experiments all split by it.
- Put numbers you may want to change, such as difficulty and rewards, in [remote config](/docs/live-ops/config/), and change them
  without uploading again.
- When you fix an error, mark its group resolved, with the version. If it comes back, it is flagged as regressed.

## A launch-day checklist

1. The event address is final, and not on a blocked word.
2. `version` is set, and will change on the next upload.
3. The Health card shows events, sessions and your version from a real itch.io load.
4. A `quiet` alert and a `new_error` alert are set.
5. Opt-out is in the game.
6. You know which dashboard you will open first.
