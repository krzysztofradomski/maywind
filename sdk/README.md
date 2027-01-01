# Maywind SDKs

Five SDKs send a game's events to your Maywind and bring its remote config and A/B tests back. They share one
contract, so a game reports the same way whichever it uses.

| SDK                        | For                                                             | Docs                                                             |
| -------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------- |
| TypeScript (the reference) | Web games, itch.io, Capacitor (iOS, Android), Electron, Tauri   | this page                                                        |
| Rust                       | Bevy, macroquad, Fyrox and custom engines on desktop and mobile | [rust/README.md](rust/README.md)                                 |
| Swift                      | iOS, iPadOS, macOS, tvOS and visionOS games                     | [swift/README.md](swift/README.md)                               |
| Godot                      | Godot 4.2+, every export target, the web included               | [godot/addons/maywind/README.md](godot/addons/maywind/README.md) |
| C and C++                  | Custom engines, SDL, raylib; anything with a C FFI              | [cpp/README.md](cpp/README.md)                                   |

## How they stay the same

The TypeScript SDK (`maywind.ts`) is the reference, and the others are ports of it: the same calls, events, offline
queue, sessions and A/B variant pick. Everything they share lives in `wire.ts`; `pnpm run contract` writes it to
`contract.json` with worked cases (which events are refused, which variant an install gets, how a queue splits into
batches) and a table of every call's name in every SDK. Each SDK's tests check themselves against that file, and a
TypeScript test fails if the file is stale or a call has no row, so a change to the contract lands in every SDK in
the same commit. A port may add what its platform needs (Rust's `pause` and `shutdown`) and leave out what it can't
do (web vitals), but never adds an event type, field or rule of its own. The design and its reasons are in
[NATIVE.md](NATIVE.md).

What every SDK does the same way:

- **Events** are queued, kept on disk, and sent in batches every 10 seconds and when the game goes to the background.
  Up to 500, and at most 1,000,000 bytes of JSON, wait while offline (the oldest go first) and are retried at the
  next send or launch. While sends fail the timer waits longer, 20 seconds, then 40, up to 5 minutes. A batch carries at most 100 events and 60,000 bytes of JSON, under a browser's 64 KiB limit
  for a request that outlives the page.
- **An event the server would refuse** (a name with spaces, a zero `earn`, a currency that isn't three capital
  letters, an empty error message) is dropped with a warning before it is queued, so it can't take its batch with it.
  If the server refuses a batch anyway (a wrong key, a version with spaces), the SDK says why once.
- **Sessions** start when the SDK starts and again after more than 5 minutes in the background, and the remote config is
  downloaded again with them.
- **Event numbers.** Each queued event gets `n`, its number within its session: 0 for the first, then +1. A batch
  that is sent again after a lost reply carries the same numbers, and the Worker stores it once. Nothing is
  written to disk for the counter, and no two processes or windows share a session.
- **Fields and error detail.** Any event can carry up to 16 named values, and an error can carry a stack trace of
  up to 4000 characters. The Worker cleans error text before storing it: query strings, fragments and credentials of
  URLs and home-folder names are removed.
- **SDK id.** Each batch says which SDK and version sent it (`sdk`), so the Setup page's Health card can show them.
- **Remote config** is downloaded at each session's start and cached, so the last values work offline. An A/B variant is picked on
  the device from the install id, so an install keeps its variant without the server knowing who it is.
- **Where web players came from.** In a browser the SDK keeps one word from a player's first visit and sends it with each
  batch (`source`): the link's `utm_source`, else the host of the site that linked to the game, else `direct`. Installed
  games send none, so the Rust, Swift and C++ SDKs have nothing to do here.
- **Platform and runtime** are detected: the OS (`ios`, `android`, `windows`, `macos`, `linux`, `tvos`, `visionos`
  or `other`) and whether the game runs in a `browser` or as an installed `app`. Only those words are sent.
- **Privacy.** Each install gets a random id tied to no device or person. No device id is read, and no IP
  address, user agent or device id is put in an event (the web SDK reads the user agent only to find the OS and to notice a bot). Players can opt out from inside the game; it is remembered and drops what was queued.

**Choose the event address once.** Every shipped build sends to it, so it is permanent. Avoid `analytics`,
`telemetry` or `track` in the hostname: ad blockers drop requests that contain them.

## TypeScript

One file with no dependencies, about 8 KB compressed. Download [`maywind.js`](https://github.com/krzysztofradomski/maywind/releases/latest/download/maywind.js) (and
[`maywind.d.ts`](https://github.com/krzysztofradomski/maywind/releases/latest/download/maywind.d.ts) for its types) from the newest [SDK release](https://github.com/krzysztofradomski/maywind/releases/latest) on GitHub. Your
admin's Setup page and `/sdk/maywind.js` on your deployment serve the same file, as of the Maywind you run.

SDK version: **1.0.0**. Every batch says which SDK and version sent it (`ts/1.0.0`; the others send `rust/`, `swift/`,
`godot/` or `cpp/` and their own version), so the admin can tell which build of an SDK a game runs.

```ts
import * as maywind from "./maywind.js";

maywind.init({
	key: "pk_...", // the game's key (public, it ships in the game)
	version: "1.0.0", // your game's version
	endpoint: "https://your-maywind.example", // where you deployed Maywind
});
```

### Options

| Option          | Default  | What it is                                                                                        |
| --------------- | -------- | ------------------------------------------------------------------------------------------------- |
| `key`           | required | The game's public key, from the admin                                                             |
| `version`       | required | The game's version: letters, digits and `. _ + -`, up to 32 characters                            |
| `previousKeys`  | none     | For a build with a new key: the game's earlier keys, newest first, so its unsent events move over |
| `endpoint`      | required | Your deployment                                                                                   |
| `flushInterval` | `10000`  | How often queued events are sent, in milliseconds                                                 |
| `performance`   | `true`   | Measure load time, web vitals and frame rate                                                      |
| `errors`        | `true`   | Report uncaught errors and unhandled rejections                                                   |
| `automated`     | `false`  | Send from a browser that a program runs too: a crawler, or your own browser tests                 |

`init` throws when `key` or `version` is missing, and does nothing the second time. Calls before `init` do nothing.
Without an `endpoint` it writes one warning to the console and stays off: nothing is sent, `config` gives its fallbacks
and `ready` resolves. So a build whose endpoint comes from a variable can leave it unset, which keeps your own test
builds out of your numbers.

It stays off in the same way in a browser that a program runs, so crawlers and headless browsers don't count as players:
where `navigator.webdriver` is true, or the user agent says bot, crawler, spider or headless. Your own Playwright or Selenium
tests are such programs; `automated: true` lets them send.

### Events

```ts
maywind.progress("level-3", "start"); // "start" | "complete" | "fail", and an optional number
maywind.progress("level-3", "complete", score);
maywind.design("shop:open"); // a custom event, with an optional number
maywind.design("boss:damage", 120);
maywind.purchase("coin_pack", 1.99, "USD", "shop"); // real money: amount, ISO currency, where (optional)
maywind.earn("coins", 50, "level_reward"); // in-game currency in, and from where (optional)
maywind.spend("coins", 200, "powerup"); // and out, and on what (optional)
maywind.ad("level_end", "show", { network: "admob", revenue: 0.01 }); // "show" | "click" | "reward" | "fail"
maywind.error("Boss fight crashed", "critical"); // "info" | "warning" | "error" (default) | "critical"
```

Names (events, stages, items, currencies, placements) are letters, digits and `_ . : / -`, up to 64 characters.
Error messages are free text, cut to 300 characters.

### Event fields

`progress`, `design`, `purchase`, `earn`, `spend`, `ad` and `error` take an optional final `fields` argument:

```ts
maywind.design("shop:open", undefined, { hero: "mage", stage: 3, boss: false });
maywind.progress("stage-3", "complete", 980, { difficulty: "hard" });
```

An event can carry up to 16 fields. Keys use the same name rules as events (up to 64 characters, including dots).
Values are strings, finite numbers or booleans. The TypeScript SDK copies fields before queueing, replaces control
characters in strings with spaces, then cuts strings to 100 characters without trimming. Invalid fields drop the
event. Avoid personal or device information in field names and values.

### Remote config and A/B tests

```ts
const speed = maywind.config("level6_wind_speed", 1); // the value, or the fallback when it isn't set
await maywind.ready; // resolves once the first download has finished or failed; never rejects
const stop = maywind.onConfig(() => applySettings()); // whenever values arrive or change; stop() stops it
maywind.variant("level6_difficulty"); // "control" | "easier" | null when the experiment isn't running
```

### Sending, opting out, erasure

```ts
await maywind.flush(); // send now; what fails stays queued
maywind.optOut(true); // no more requests, and the queue is dropped, remembered; optOut(false) starts again
maywind.isOptedOut();
maywind.installId(); // this install's id, sent with every batch
```

An opted-out install makes no request at all, the config download included: `ready` resolves at once, `config` gives the
cached values, and `optOut(false)` makes the download the start skipped. `optOut` works before `init`. Where storage is
blocked or full the choice holds until the page is closed.

To let players ask for their data to be erased, show `installId()` where they can copy it (a settings or privacy
screen). The game's Setup page in the admin erases an install by that id: its events, first-seen record, A/B groups
and segment memberships. It works before `init` and while opted out. Every native SDK has it too (`install_id()` in
Rust, C++ and Godot, `maywind_install_id` in C, `Maywind.installId()` in Swift); there it is empty before start.

### What it does by itself

- **Lifecycle.** Events are sent every 10 seconds, and with `navigator.sendBeacon` when the page is hidden or
  closed. A beacon gets no reply, so its events stay queued until the next send has them confirmed; the Worker stores
  an event it receives twice once. A session ends when the page is hidden; one hidden more than 5 minutes starts a new session, and downloads the config again, when it shows.
- **Storage.** The queue, the install id, the cached config and the opt-out are kept in `localStorage`. The game's
  data is kept per game key (`mw_q:<key>`, `mw_cfg:<key>`, `mw_ab:<key>`, `mw_src:<key>`), so games sharing a site never send each
  other's events; the install id (`mw_id`) and the opt-out (`mw_off`) are the player's on that browser. Private
  browsing may lose them between visits.
- **Performance.** Time to first byte, first and largest contentful paint, page load, interaction delay, layout
  shift, frame rate and the share of slow frames (over 50 ms), sent when the page is hidden. A browser that can't
  measure one of them sends the rest. They appear on the Performance dashboard.
- **Time to playable.** Call `maywind.playable()` when the game can be played (menu shown, first level loaded). It
  sends the milliseconds since `init` as the `boot` performance number, once per session; after a new session starts,
  the next call measures from that session's start. There is no memory call: browsers don't expose memory reliably.
- **Detection.** The OS comes from the browser's client hint (`navigator.userAgentData.platform`) where there is one,
  else from the user agent; Safari on an iPad says it is a Mac, and its touch screen gives it away. A page in
  Capacitor's native shell, Electron or Tauri is an `app`; everything else is a `browser`.

### Developing it

`sdk/maywind.ts` imports `sdk/wire.ts`; the build (`node scripts/build.ts`) inlines it, so what ships is one file.
Its tests are `test/unit/sdk.test.ts` (the built SDK in a pretend browser, against the real Worker) and
`test/unit/contract.test.ts`; `pnpm run test:unit` runs them. After changing `wire.ts`, run `pnpm run contract` and
bring the other SDKs along.

### Error detail and browser capture

`error(message, severity = "error", fields?, detail?)` accepts an optional stack trace as the fourth argument,
keeping existing fields callers compatible. Detail is limited to 4000 characters; line endings are normalized,
tabs and newlines are kept, and other control characters become spaces.

In browsers, `init` captures uncaught `error` events and unhandled promise rejections by default, including their
stack when available. Both share a limit of 10 automatic errors in any minute. Manual `error` calls are not
limited. Set `init({ ..., errors: false })` to disable automatic capture. Reporting leaves the browser's default
error handling in place and respects `optOut`. The cross-origin "Script error." the browser gives for a script it
won't describe carries nothing to act on, so it is ignored.

Errors with the same message and the same first frame of your own code get the same fingerprint, so the admin counts
one bug once. A minified bundle groups less well across builds: its function names change from one build to the
next. Before storing, the Worker (and each SDK before queueing) cuts URL query strings, fragments and credentials, and
replaces home folders with `~` in the message and detail (`C:\Users\John Smith\AppData` becomes `~\AppData`, and
`open /Users/ana` becomes `open ~`).
