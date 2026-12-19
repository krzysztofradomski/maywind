---

title: Choosing an SDK
description: Which Maywind SDK fits your game engine and platform, and what each one does for you.
section: SDKs
order: 1
---

Maywind has five SDKs. They send the same events to the same address, so a game reports the same way whichever one it
uses. The TypeScript SDK is the reference. The others are ports of it: the same calls, events, offline queue, sessions
and A/B variant pick, checked against it by their tests.

## Which one

| Your game is                                                                      | Use                          | Notes                                                                                                                     |
| --------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| A web game (itch.io, your own site), or wrapped with Capacitor, Electron or Tauri | [TypeScript](/docs/sdks/ts/) | One file, no dependencies. Reports uncaught errors and browser performance for you.                                       |
| Made in Rust (Bevy, macroquad, Fyrox)                                             | [Rust](/docs/sdks/rust/)     | Windows, macOS, Linux, iOS and Android. You tell it when the game pauses, resumes and quits.                              |
| Native for Apple platforms                                                        | [Swift](/docs/sdks/swift/)   | Swift Package Manager. iOS 15, macOS 12, tvOS 15 and visionOS 1. Hears app lifecycle by itself. Ships a privacy manifest. |
| Made in Godot 4.2 or newer                                                        | [Godot](/docs/sdks/godot/)   | An addon you copy into the project. Every export target, the web too.                                                     |
| Made in C or C++ (Unreal*, SDL, your own engine)                                  | [C and C++](/docs/sdks/cpp/) | A C header and a C++17 wrapper over the Rust SDK, linked as a static library.                                             |

\* Unreal can link the C++ library, but there is no plugin and it hasn't been tested yet. Unity has no SDK: see
[the FAQ](/faq/#is-there-a-unity-or-unreal-sdk).

A web game inside an app shell is still the TypeScript SDK. It detects `app` as the runtime for Electron, Capacitor and
Tauri builds.

## What every SDK does

- Finds the platform (the OS) and the runtime (`browser` or `app`) by itself, and sends only that one word.
- Makes a random install id and keeps it. It reads no advertising id, vendor id or hardware
  id. The web SDK looks at the browser's user agent to find the OS, and doesn't put it in its events.
- Starts a session on launch and a new one after the game has been in the background for more than 5 minutes.
- Queues events on disk, sends them in batches and retries when offline. See [Offline and queues](/docs/offline-and-queues/).
- Downloads remote config and keeps the last values for offline use, and picks the A/B variant for the install.
- Lets the player opt out. See [Privacy and opt-out](/docs/privacy-and-opt-out/).
- Reports the SDK id (such as `ts/1.0.0`) in each batch, so the Setup page can show which builds a game runs.

## Where they differ

- **Lifecycle.** The Rust and C++ SDKs need `pause()`, `resume()` and `shutdown()` from your game. Swift and Godot hear
  these from the app.
- **Errors.** The TypeScript SDK catches uncaught errors and rejected promises on its own. Rust and C++ can report panics (`capture_panics()`), and Swift can report uncaught Foundation exceptions (`captureExceptions()`). Godot has no hook for script errors, so it reports only what you pass to `error()`.
- **Performance.** The TypeScript SDK measures page load, interaction delay, layout shift and frame rate. The native
  SDKs measure frame rate and the share of slow frames. All of them can send boot time with `playable()`. The native ones
  also send memory use. See [Measurements](/docs/measurements/).
- **Storage.** The browser uses `localStorage`. The native SDKs write files to the app's data folder, and Godot uses
  `user://maywind/` (IndexedDB on the web).

Every [SDK release]({{fact:repository}}/releases/latest) on GitHub lists each SDK's version and carries the files to download: `maywind.js`, the
Godot addon as a zip and the C and C++ libraries.

The SDK pages are generated from each SDK's own README, so they show the calls as they are today.

## Before you ship

Deploy the Worker first, then ship games built with the new SDK. An older Worker does not know the newer SDKs' event
numbers, fields, error detail or SDK id.
