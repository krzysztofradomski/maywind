---

title: Privacy and opt-out
description: What Maywind stores about an install, what it never stores, how error text is cleaned, and how a player opts out or asks for erasure.
section: SDKs
order: 2
---

Maywind is built so that it cannot tell you who a player is. This page lists what it keeps, what it does not, and what you
can offer players.

## What is stored

- **An install id.** A random id, 16 random bytes written as 32 hex characters, made on the first launch. It is not tied to
  a device or a person. One person on two devices is two installs.
- **The platform and the runtime.** One word each: `ios`, `android`, `windows`, `macos`, `linux`, `tvos`, `visionos` or
  `other`, and `browser` or `app`.
- **The game's version**, as your game sets it.
- **A country.** A two-letter code that Cloudflare finds at the edge. On celld your own proxy supplies it.
- **Where a web player came from.** One word from their first visit: the link's `utm_source`, else the host of the site that
  linked to the game, like `itch.io`, else `direct`. Never the page's address or anything after the host. Installed games
  have none.
- **The events your game sends.** Names, values and fields are yours to choose.

Members who can edit a game can open [one install's events](/docs/analysis/players/), to see what led to an error. They see the
random id, never a person.

## What is not stored

- No IP addresses and no user agents. Every web request carries both. Maywind uses the address only to count
  requests against its rate limits, never reads the user agent, and stores neither. The web SDK reads the browser's user agent on
  the device to find the OS and to notice a bot, and puts only the platform word in what it sends.
- No advertising id, vendor id or hardware id. The SDKs do not read them.
- No cookies. The SDK uses local storage for its queue, install id and cached config.
- No invocation logs or traces. They are off, because they record request metadata.

## Keep personal data out of what you send

Cleaning finds paths and URLs. It does not find names. Do not put email addresses, player names or typed text in field
values, event names or error messages.

## How error text is cleaned

Error text comes from the game, so the SDK cleans it and the Worker cleans it again before it is stored.

- URL query strings and fragments are cut off: `https://x.test/a?token=1` becomes `https://x.test/a`.
- Credentials in a URL, the part before an `@` in its host, are dropped.
- Home-folder names become `~`: `/Users/ana/game.ts` becomes `~/game.ts`. The same goes for `/home/` and `C:\Users\ana\`.
- Control characters are removed. A stack trace keeps its newlines and tabs.
- A message is cut to {{fact:max_message}} characters and the detail to {{fact:max_detail}}.

It does not cover URLs without `scheme://`, percent-encoded delimiters, or a password that holds a `/` or a space.
[Errors and stacks](/docs/errors-and-stacks/) has the full list.

## Opt-out

Give players a switch in your settings screen:

```ts
maywind.optOut(true); // stops sending, deletes queued events, and is remembered
maywind.optOut(false); // starts again
```

The other SDKs have the same call: `opt_out(true)` in Rust, C++ and Godot, `Maywind.optOut(true)` in Swift. An opted-out
install makes no requests: it sends no events, the automatic error capture respects it, and it does not download the
config. `config` goes on with the last values downloaded, or your fallbacks, until the player opts back in. In a browser it
holds for every open tab of the game.

A browser that blocks storage can't remember the choice, so there it holds until the page is closed. If your game keeps the
choice itself, call `optOut(true)` before `init`, and that visit makes no request either. In the other SDKs the call works
after the start.

## Leave your own play out of the numbers

A few developers can outweigh a small game's players. Three ways to keep your own sessions out:

- **Test builds.** Leave `endpoint` empty in them, for example by setting it from a build variable that only the release
  has. The SDK then sends nothing and says so once, and `config` gives its fallbacks. In Rust `init` returns
  an error for this, so don't stop the game on it. In Swift, where the endpoint is a `URL`, don't call `start`.
- **Your own devices, in the released game.** Opt them out once, as above. In a browser you can do it without a new build:
  open the game, run `localStorage.setItem("mw_off", "1")` in the browser's console, and reload.
- **What you sent already.** Erase your install, as below. Opt out first, or your next session makes it a new player.

## Bots and automated tests

Crawlers and headless browsers open web games too. Each visit would count as a new player who leaves within a second, often
with an error, because such a browser has no WebGL. So in a browser run by a program the web SDK, and a Godot web export, send
nothing and download nothing: `config` gives its fallbacks, and the console says so once. They tell by the browser's
`navigator.webdriver` and by a user agent that says bot, crawler, spider or headless, both read on the device only. A bot
that hides what it is still counts. To leave those out of a chart, use a [segment](/docs/analysis/segments/) of players who
played for at least a few seconds.

Your own browser tests (Playwright, Selenium) are programs as well. To have them send, pass `automated: true` to `init`, or
`automated = true` to `Maywind.start` in Godot.

## Erasure

When a player asks for their data to be erased, ask for their install id. Show it where they can copy it:
`installId()` in the TypeScript SDK and Swift, `install_id()` in Rust and C++, `Maywind.install_id()` in Godot.

Then, on the game's Setup page, use **Erase an install**. It deletes that install's events, its first-seen record, its A/B
assignments and its segment membership in that game. It cannot be undone. See [Retention and erasure](/docs/data/retention/).

## For store listings

The Swift SDK ships a privacy manifest (`PrivacyInfo.xcprivacy`): no tracking, with product interaction, purchase
history, performance and crash data collected. Check the manifest against what your own game sends before you submit.
