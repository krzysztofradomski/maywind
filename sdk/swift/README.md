# Maywind for Swift

Game analytics, remote config and A/B tests for a [Maywind](../../README.md) server you run yourself. For iOS,
iPadOS, macOS (Mac Catalyst included), tvOS and visionOS games: SpriteKit, SceneKit, RealityKit, Metal, SwiftUI. A
port of the TypeScript SDK, held to its contract by this package's tests; what all the SDKs share is in
[../README.md](../README.md).

## Install

In Xcode, File → Add Package Dependencies, and paste this repository's address. Or in `Package.swift`:

```swift
.package(url: "https://github.com/krzysztofradomski/maywind", branch: "main"),
// and in your target: .product(name: "Maywind", package: "maywind")
```

The manifest sits at the repository's root, where SwiftPM looks for it, and points here. iOS 15, macOS 12, tvOS 15,
visionOS 1; Swift 6. Foundation only, no dependencies. It ships its App Store privacy manifest
(`PrivacyInfo.xcprivacy`): no tracking; product interaction, purchase history, performance and crash data collected
and linked to no one. Games need no tracking prompt for it.

## Start

```swift
import Maywind

try Maywind.start(
	key: "pk_...",                                         // the game's public key, from the admin
	version: "1.0.0",                                      // letters, digits and . _ + -, up to 32 characters
	endpoint: URL(string: "https://your-maywind.example")! // your deployment
)
```

| Parameter        | Default                             | What it is                                                                                                                                     |
| ---------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`, `version` | required                            | As above                                                                                                                                       |
| `endpoint`       | required                            | Your deployment                                                                                                                                |
| `performance`    | `true`                              | Measure frame rate on iOS, tvOS and visionOS                                                                                                   |
| `dataDirectory`  | Application Support/maywind/`<key>` | Where the queue, install id and cached config are kept (Caches on tvOS, which keeps no Application Support)                                    |
| `previousKeys`   | `[]`                                | For a build with a new key: the game's earlier keys, newest first, so players keep their install id and opt-out. Not used with `dataDirectory` |

SDK version: **2.0.0**. Every batch says `swift/2.0.0`, so the admin can tell which build of the SDK a game runs.

`start` throws `Maywind.StartError.missingKeyOrVersion` when either is empty, or `.dataDirectory` when the folder
can't be made. It runs once; later calls do nothing. Calls before `start` do nothing. Every function is safe to call
from any thread.

## Events

```swift
Maywind.progress("level-3", .start)
Maywind.progress("level-3", .complete, value: score)   // .start | .complete | .fail, and an optional number
Maywind.design("shop:open")                            // a custom event, with an optional value:
Maywind.design("boss:damage", value: 120)
Maywind.purchase("coin_pack", amount: 1.99, currency: "USD", place: "shop") // real money
Maywind.earn("coins", 50, from: "level_reward")        // in-game currency in
Maywind.spend("coins", 200, on: "powerup")             // and out
Maywind.ad("level_end", .show, network: "admob", revenue: 0.01) // .show | .click | .reward | .fail
Maywind.error("Boss fight crashed", severity: .critical)        // .info | .warning | .error (default) | .critical
```

Names are letters, digits and `_ . : / -`, up to 64 characters; an event that breaks a rule is dropped with a
printed warning. Error messages are cut to 300 characters and written to disk at once.

## Event fields

Every event call accepts a last optional `fields: [String: MaywindField]? = nil` parameter:

```swift
Maywind.design("hero:pick", fields: ["hero": .string("mage"), "lvl": .number(3), "boss": .bool(true)])
Maywind.progress("level-3", .complete, value: 980, fields: ["hero": .string("mage")])
```

Attach up to 16 named values. Keys follow the event-name rule above (1–64 characters); values are
`.string(String)`, `.number(Double)` or `.bool(Bool)`. Too many fields, an invalid key or a non-finite number drops
the whole event with the usual warning. Fields travel as a JSON object and stay with events saved offline. The
SDK replaces each run of control characters in string values with one space, then cuts to 100 Unicode scalars
before queueing. The server also cleans and cuts string values. Omit `fields` for existing calls.

## Errors

`Maywind.error(message, severity: .error, fields: nil, detail: nil)` accepts optional stack detail after fields.
Detail keeps newlines and tabs; CRLF, CR and Unicode line separators become newlines, other control characters
become individual spaces, and the result is cut to 4000 Unicode scalars. Missing or empty detail is omitted.

On Apple platforms, call `Maywind.captureExceptions()` to report uncaught Foundation exceptions as critical errors:
the name and reason form the message, with `callStackSymbols` as detail. It installs once, saves immediately,
waits up to two seconds to flush, then calls the previous handler. This covers NSException, not Swift errors,
`fatalError`, traps or signals. It is unavailable on platforms without NSException.

Before queueing, the message and detail lose URL query strings and fragments, and home-folder names become `~`; the Worker does the same again. Errors with the same message and first frame of your own code share a fingerprint in the admin.

## Remote config and A/B tests

```swift
await Maywind.ready()                                          // the first download finished or failed
let speed = Maywind.config("level6_wind_speed", default: 1.0)  // any Decodable; the default if missing or another type
let lives = Maywind.config("lives", default: 3)
let listener = Maywind.onConfig { applySettings() }            // on the main queue, whenever values arrive or change
listener.stop()
Maywind.variant("level6_difficulty")                           // String?, nil when the experiment isn't running
```

Values are decoded into the type of the default: `1.5` is not an `Int`, and `1` is not a `Bool`, so either gives the
default back.

## Sending, opting out

```swift
await Maywind.flush()    // send now; what fails stays queued
Maywind.optOut(true)     // stop sending and drop the queue, remembered; optOut(false) starts again
Maywind.isOptedOut()
Maywind.installId()      // this install's id, sent with every batch; nil before start
```

Show `installId()` where a player can copy it, so they can ask you to erase their data: the game's Setup page in the
admin erases an install by it.

## What it does by itself

- **Lifecycle.** On iOS, tvOS and visionOS, going to the background ends the session, reports frame rate and sends
  inside a background task; coming back after more than 5 minutes starts a new session and downloads the config again; quitting sends, waiting at
  most 2 seconds. On macOS the same happens when the app resigns and regains active, and when it quits. Events are
  also sent every 10 seconds, less often while sends fail.
- **Frame rate.** A `CADisplayLink` counts the frames shown while the game is in front, and the share slower than
  50 ms; both go with the session's end once there are 60 frames. `performance: false` turns it off. Not on macOS.
- **Time to playable and memory.** `Maywind.playable()` sends the milliseconds since `start` as the `boot`
  performance number, once per session (call it when the game can be played). `Maywind.memory(mb)` sends resident
  memory as `memory_mb`; every 60 seconds while the game is in front the SDK samples the app's footprint
  (`task_info`, `phys_footprint`) by itself. `memory: false` in `start` turns the sampling off. Call `memory(mb)`
  occasionally (for example per level), not every frame.
- **Event numbers.** Each queued event gets `n`, its number within its session (0, then +1), kept when it is saved and sent again, so the Worker stores a resent batch once. The batch's `sdk` is `swift/<version>`.
- **Storage.** Files in the data folder: `mw_q` (the queue), `mw_id` (the install id), `mw_cfg` (the cached config),
  `mw_off` (opted out) and `mw_ab` (the variants last reported), each written atomically. No `UserDefaults`.
- **Platform.** Where it runs, not what it was built for: `ios` on iPhone and iPad (and an iPad app running as it is
  on Vision Pro), `macos` for Mac apps, Mac Catalyst and an iPad app installed on an Apple-silicon Mac, `tvos`,
  `visionos`. The runtime is always `app`.
- **Sending.** A 5xx, a 429 or no network keeps the events for the next try; a 4xx is final and printed once.

## Developing it

From the repository's root:

```sh
swift test                                   # the contract (sdk/contract.json), behaviour, the API
swift run MaywindSmoke                       # what test/e2e/native.test.ts runs against the Worker
xcodebuild -scheme Maywind -destination 'generic/platform=iOS' build   # and tvOS, visionOS
```

`Tests/MaywindTests/MaywindTests.swift` checks every constant and case in `sdk/contract.json`, with HTTP faked by a
`URLProtocol`; `APITests.swift` calls every function the contract's API table gives Swift. The tests also run on
Linux, where the UIKit and AppKit parts are compiled out. CI holds `Maywind.swift` to 75% of lines and functions.
