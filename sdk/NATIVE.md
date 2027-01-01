# SDKs beyond TypeScript: Rust, Swift, Godot, C++ (design)

Status: built, December 2026. All of it is in the repository and its tests pass; the notes marked **As built** say
where the build went another way than this design first planned. No game ships an SDK yet, so the wire format was
still free to change, and this changed it once, before the first game does.

More clients for the same Worker, same endpoints (`POST /v1/e?k=`, `GET /v1/c?k=&i=&p=&r=&v=`):

- **Rust**, a crate for Bevy, macroquad, Fyrox and custom engines on Windows, macOS, Linux, iOS and Android.
- **Swift**, a package for iOS, iPadOS, macOS, tvOS and visionOS games (SpriteKit, SceneKit, RealityKit, Metal).
- **Godot**, an addon in GDScript for Godot 4.2+, on every export target, the web included.
- **C++** (and C, and anything with a C FFI), a header over the Rust crate, for custom engines, SDL, raylib.

Three implementations to keep in step besides TS (Rust, Swift, GDScript), not four: C++ is the Rust crate behind a
C ABI. Why is in the C++ section.

## The TypeScript SDK is the contract

`sdk/maywind.ts` with `sdk/wire.ts` is the default SDK and the definition of what an SDK is. The others are
ports of it: the same calls, the same events, the same queue, session and variant rules. They may add what their
platform needs and the browser gave for free (Rust's `pause()`, `resume()`, `shutdown()`, `frame()`), and they may
leave out what their platform can't do (web vitals). They never add an event type, a field, a value or a rule of
their own: that goes into the TS SDK first and reaches the others from there.

**What the contract is:** everything on the wire (endpoints, batch fields, event types, statuses, the name rule,
limits, platform and runtime values, `problem()`), the behaviour that shapes the data (queue size, session timeout,
flush interval, batch splitting, variant assignment, what is stored under which name) and the public calls.

**How a change reaches every SDK:**

1. Every value lives in `sdk/wire.ts`. The constants now private to `maywind.ts` (`MAX_QUEUE`,
   `NEW_SESSION_AFTER_MS`, the 10 s flush interval, the storage names) move there.
2. `scripts/contract.ts` writes `sdk/contract.json` from `wire.ts` and the built SDK: every value, plus cases (an
   event and what `problem()` says of it; an install, an experiment and the variant it gets; a queue and the batches
   it becomes) and the API table (each TS export and its Rust, Swift, Godot and C++ names, or `-` with a reason). A TS unit
   test fails when the file is stale, or when `maywind.ts` exports something the API table doesn't list.
3. Each port's tests (`cargo test`, `swift test`, Godot headless, `ctest`) load `contract.json` and fail on any
   constant, value set or case they disagree with. Each has an API test that calls every function in the table (a
   missing one doesn't compile, or in GDScript fails when the test runs), and the TS test checks those files name
   every row.
4. All of them run in the one pipeline. A contract change is one commit: the TS change, the regenerated
   `contract.json` and every port. Changing only the TS SDK leaves the build red.

The rule goes into `AGENTS.md` beside "the event address is permanent", so agents keep to it too.

## Platform and runtime

Two fields on every batch, both detected by the SDK, neither ever passed in by the game:

- **`platform`**: the OS the install runs on: `ios`, `android`, `windows`, `macos`, `linux`, `tvos`, `visionos`,
  or `other`.
- **`runtime`**: `browser` (a web page) or `app` (anything installed: native, Electron, Capacitor, Tauri).

Two fields because each answers its own question. Platform says which OS to port to or test on; runtime says
whether players come through the browser or an installed build. One field can't do both: today's `web` hides
whether a web player is on a phone, and today's `steam` hides the OS. `web` and `steam` go away. The store (Steam,
itch.io, App Store) can't be detected, so it isn't recorded; a game that wants it puts it in the version
(`1.2.0-steam`, which the version rule allows). `other` exists so an OS nobody listed (ChromeOS, a BSD, a console)
still counts instead of losing the batch; a new value is added when one shows up in numbers.

| Where it runs                               | platform        | runtime   | How it's known                                                                                                                                                                                  |
| ------------------------------------------- | --------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TS: browser                                 | the OS          | `browser` | `navigator.userAgentData.platform` where it exists, else the OS token in `navigator.userAgent`                                                                                                  |
| TS: Safari on an iPad                       | `ios`           | `browser` | iPadOS Safari claims to be a Mac; `Macintosh` with `navigator.maxTouchPoints > 1` is an iPad                                                                                                    |
| TS: Capacitor build                         | `ios`/`android` | `app`     | `Capacitor.isNativePlatform()` and `getPlatform()`                                                                                                                                              |
| TS: Electron build                          | the OS          | `app`     | `Electron/` in the user agent                                                                                                                                                                   |
| TS: Tauri build                             | the OS          | `app`     | `__TAURI_INTERNALS__` on `globalThis`                                                                                                                                                           |
| Rust: any build                             | the OS          | `app`     | `cfg!(target_os)`: windows, macos, linux, ios, android; anything else `other`. Steam Deck is `linux`                                                                                            |
| Swift: iPhone, iPad                         | `ios`           | `app`     | compiled for iOS, and neither Mac check holds                                                                                                                                                   |
| Swift: Mac app, Catalyst, iPad app on a Mac | `macos`         | `app`     | compiled for macOS; `targetEnvironment(macCatalyst)`; `ProcessInfo.processInfo.isiOSAppOnMac` at run time                                                                                       |
| Swift: Apple TV                             | `tvos`          | `app`     | compiled for tvOS                                                                                                                                                                               |
| Swift: Vision Pro                           | `visionos`      | `app`     | compiled for visionOS. An iPad app running there unchanged reports `ios`                                                                                                                        |
| Godot: exported app                         | the OS          | `app`     | `OS.get_name()`: Windows, macOS, Linux, Android, iOS, visionOS; the BSDs and anything else `other`                                                                                              |
| Godot: web export                           | the OS          | `browser` | `OS.has_feature("web")`, then the `web_windows`, `web_macos`, `web_linuxbsd`, `web_android`, `web_ios` tags; `web_macos` with `maxTouchPoints > 1` (read through `JavaScriptBridge`) is an iPad |
| C++: any build                              | as Rust         | `app`     | it is the Rust crate                                                                                                                                                                            |

**iOS vs macOS** follows the machine, not the build: an iPad game a player installs on their Apple-silicon Mac is
`macos`, because the player is at a Mac and the session behaves like one (window focus, no background kill). The
same goes for the web: an iPad's Safari is `ios` though it says Macintosh.

The browser's OS is read in the browser and only the one word is sent. The Worker still reads no user agent, and
Android's user agent says Linux, so Android is checked first. `web_linuxbsd` is `linux`: the BSDs don't run browser
games in numbers that matter. The browser detection rules get their cases in
`test/unit/sdk.test.ts` (TS only, since only the TS SDK runs in a browser).

**What changes in the Worker** (nothing is integrated, so this is a rewrite, not a compatibility layer):
`PLATFORMS` and a new `RUNTIMES` in `wire.ts`, checked by `validate.ts`; a `runtime` column written straight into
`events` in `0001_init.sql` and `install_log` in `0003_studio.sql` (its backfill select too), with no new
migration: there are no production games, so the data is wiped, not migrated; `runtime` becomes a dimension next to platform, version and country (`Dim` and `SEG` in
`catalogue.ts`, the `:runtime` filter in `metrics.ts`, the filter in `api.ts`, the MCP tool arguments, the admin's
filter bar); `PLATFORM_COLOR` gets the seven named OSes (8 series colours, `other` stays grey) and runtime gets its
own two; `demo.ts` generates the new values; `GLOSSARY.md` defines Platform and Runtime.

D1 records migrations as applied by file name, so an edited file never runs again on a database that has it. The
wipe: locally, delete `.wrangler/state` and `pnpm run dev` builds it fresh; in production, a one-off reset at the
next deploy (drop every table, `d1_migrations` included, empty the `KEYS` namespace, apply the migrations, add the
games again and put their new keys in the builds). The production reset is run only after an explicit yes at that
deploy.

## Contract details the ports must match

- FNV-1a in JS hashes UTF-16 code units. Install ids are hex and experiment ids match `NAME` (ASCII), so hashing
  UTF-8 bytes gives the same number. The native ports hash bytes and say why in a `ponytail:` comment; the
  `assign` cases in `contract.json` catch any difference.
- `problem()`'s error strings are part of the contract: the ports log the same words.
- GDScript's JSON parser reads every number back as a float, and a large float can print in exponent form. The
  Godot port turns `ts` back into an `int` before it sends a queue it loaded from disk, and the contract's batch
  cases include a reloaded queue. FNV-1a there masks to 32 bits after each multiply (GDScript ints are 64-bit).
- A value that isn't a finite number can't appear in JSON, so `NaN` and infinity cases live in each native SDK's own
  unit tests rather than in `contract.json`.

## Behaviour the ports share

| TS SDK                                                              | Native                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `localStorage` keys `mw_q`, `mw_id`, `mw_off`, `mw_cfg`, `mw_ab`    | Files of the same names in a `maywind/<key>/` folder in the app's data directory; written to a temp file and renamed, so a crash mid-write never leaves a damaged queue                                                                       |
| `init({ previousKeys })` after a key change                         | The first earlier key's folder found is renamed to the new key's, unless that exists; used where it is when it can't be renamed                                                                                                               |
| Queue saved on every push                                           | Saved on each flush tick, on pause and shutdown, and right after `error()`. Ceiling: a crash loses up to one flush interval of ordinary events; errors are kept                                                                               |
| `setInterval(flush, 10000)`                                         | One background thread (Rust) / serial dispatch queue (Swift) that flushes every `flush_interval`                                                                                                                                              |
| `visibilitychange` hidden / shown                                   | Rust: the game calls `pause()` / `resume()` (window focus, app suspend). Swift: app lifecycle notifications, automatic                                                                                                                        |
| `pagehide` + `sendBeacon`                                           | Rust: `shutdown()`, a blocking flush with a 2 s cap. Swift: flush inside `beginBackgroundTask` on iOS, `willTerminate` on macOS                                                                                                               |
| 5 min hidden starts a new session                                   | Same rule, same constant                                                                                                                                                                                                                      |
| `session_end` value = ms since start                                | Same                                                                                                                                                                                                                                          |
| 500 events and 1,000,000 bytes kept, oldest dropped                 | Same                                                                                                                                                                                                                                          |
| 4xx: drop the batch, warn once; 5xx/429/offline: keep, retry slower | Same                                                                                                                                                                                                                                          |
| Batches: one session and version, 100 events, 60,000 bytes          | Same, through the fixture-tested `next_batch`                                                                                                                                                                                                 |
| `ab` sent when the assignment changes                               | Same, compared against the `mw_ab` file                                                                                                                                                                                                       |
| Config cached, last values used offline                             | Same                                                                                                                                                                                                                                          |
| Web vitals and frame rate                                           | Frame rate and slow-frame share only (`fps`, `slow_frames`, same names, same >50 ms rule). Rust: the game calls `frame()` once per frame. Swift: `CADisplayLink` on iOS, tvOS and visionOS, automatic. No load timings: there is no page load |

Time to playable and memory: `playable()` sends the `perf` event `boot` (milliseconds since init or start, on a monotonic
clock), once per session; `memory(mb)` sends `memory_mb` and every 60 seconds a native SDK samples it while a session is
active: Rust on Linux and Android only (`/proc/self/status`), Swift from `task_info`, Godot from
`OS.get_static_memory_usage()`, which is Godot's own allocations and only in debug builds (it reads 0 in a release
export, so Godot samples nothing there: release games call `memory(mb)` themselves). Call `memory(mb)` occasionally,
for example per level, not every frame. The TS SDK has `playable()` and no `memory`.

C++ behaves exactly as Rust, being Rust. Godot differs in three places: storage is `user://maywind/` (IndexedDB on
the web, so it works in a browser too); the timer, lifecycle and frame rate come from the autoload node itself
(`_process` for frames, `NOTIFICATION_APPLICATION_FOCUS_OUT`/`IN` and `PAUSED`/`RESUMED` for hidden and shown,
`sendBeacon` through `JavaScriptBridge` on the web); and on quit it only saves the queue, which is sent at the next
launch, because holding the quit for a request would mean switching off `auto_accept_quit` behind the game's back.

Install ids are 16 random bytes as 32 hex characters, as in the TS SDK, from the OS random source. Nothing about the
device is read: no IDFA, no vendor id, no hardware id, no user agent.

## Rust: crate `maywind`

```rust
use maywind::{AdAction, Progress, Severity};

let mut options = maywind::Options::new("pk_...", env!("CARGO_PKG_VERSION"));
options.endpoint = "https://your-maywind.example".into(); // flush_interval 10 s, data_dir: the OS app-data folder
maywind::init(options)?; // platform is the OS, detected; Err only for an empty key or version, a data_dir it can't create, or none given on Android

maywind::progress("level-3", Progress::Complete, Some(score), None);
maywind::design("shop:open", None, None);
maywind::purchase("coin_pack", 1.99, "USD", None, None);
maywind::earn("coins", 50.0, Some("level_reward"), None);
maywind::spend("coins", 200.0, Some("powerup"), None);
maywind::ad("level_end", AdAction::Show, Some("admob"), Some(0.01), None);
maywind::error("Boss fight crashed", Severity::Error, None);

maywind::wait_ready(Duration::from_secs(2));            // first config download done or failed; false on timeout
let speed: f64 = maywind::config("level6_wind_speed", 1.0); // any serde type; the fallback if missing or the wrong type
maywind::on_config(|| reload_settings());                // runs on the SDK thread
maywind::variant("level6_difficulty");                   // Option<String>

maywind::frame();    // once per frame, if you want fps on the Performance dashboard
maywind::pause();    // focus lost / app suspended: ends the session, sends now
maywind::resume();
maywind::shutdown(); // before exit: session_end and a final send, at most 2 s
maywind::opt_out(true);
```

- **Free functions over one global**, as the TS SDK is a module. Games log from systems, callbacks and threads
  that never see a client handle. Calls before `init` do nothing, as in TS.
- **Blocking, no async runtime.** Bevy and macroquad don't run tokio. Calls lock a `Mutex`, push, return; the
  background thread sends with `ureq`.
- **Dependencies:** `ureq` (blocking HTTP, rustls), `serde` + `serde_json` (config values are arbitrary JSON),
  `getrandom`, `log` (warnings go where the game's logger sends them, Bevy included). The TS rule "no
  dependencies" can't hold: std has no HTTP or TLS. These are the smallest common choices.
- **`data_dir` default:** `%APPDATA%` on Windows, `~/Library/Application Support` on macOS, `$XDG_DATA_HOME` or
  `~/.local/share` on Linux, `$HOME/Library/Application Support` inside the app container on iOS, then
  `maywind/<key>/`. A dozen lines from env vars, no `dirs` crate. Android has no such variable: the game passes its
  files directory (Bevy and `android-activity` hand it over), and `init` says so if it's missing.
- **Not covered:** wasm32. A Rust game in the browser should load the TS SDK through `wasm-bindgen`; `ureq` and
  files don't exist there.
- **Lives in** `sdk/rust/` (`Cargo.toml`, `src/lib.rs`, `tests/`). Published to crates.io; a git dependency works too.
  `rustfmt.toml`: `hard_tabs = true`, `max_width = 120`. Clippy with `-D warnings`.

## Swift: package `Maywind`

```swift
import Maywind

Maywind.start(key: "pk_...", version: "1.0.0", endpoint: URL(string: "https://your-maywind.example")!)
// platform and runtime are detected (see above). performance: false turns frame rate off.

Maywind.progress("level-3", .complete, value: score)
Maywind.design("shop:open")
Maywind.purchase("coin_pack", amount: 1.99, currency: "USD")
Maywind.earn("coins", 50, from: "level_reward")
Maywind.spend("coins", 200, on: "powerup")
Maywind.ad("level_end", .show, network: "admob", revenue: 0.01)
Maywind.error("Boss fight crashed", severity: .critical)

await Maywind.ready()                                       // first config download, or failure
let speed = Maywind.config("level6_wind_speed", default: 1.0) // the default if missing or the wrong type
Maywind.onConfig { applySettings() }                        // on the main queue
Maywind.variant("level6_difficulty")                        // String?

Maywind.optOut(true)
```

- **`start`, not `init`**: `Maywind.init` reads as an initializer in Swift.
- **A caseless `enum Maywind` with static functions**, for the same reason as the Rust globals. State lives in one
  `final class` guarded by an `NSLock`, marked `@unchecked Sendable` with a comment saying the lock is why, so
  the package builds under Swift 6 strict concurrency.
- **Foundation only, no dependencies**: `URLSession`, `JSONSerialization`, `FileManager`,
  `SecRandomCopyBytes`. UIKit and AppKit only behind `#if canImport`, for lifecycle notifications and
  `CADisplayLink`.
- **`config` is `Decodable`.** **As built:** values are kept as a small JSON enum and decoded into `T`, so a JSON
  `1` never reads as `true` and `1.5` is not an `Int` (the `as? T` first planned had that `NSNumber` problem). Random
  ids come from `SystemRandomNumberGenerator`, which also runs on Linux, rather than `SecRandomCopyBytes`.
- **Lifecycle:** `didEnterBackground` = the TS "hidden" (fps, `session_end`, send inside a background task);
  `willEnterForeground` after 5 min = new session. macOS: `didResignActive` / `didBecomeActive`, `willTerminate`.
- **Privacy manifest** (`PrivacyInfo.xcprivacy`), which the App Store requires of SDKs: no tracking, no tracking
  domains; collected and not linked to identity: product interaction, purchase history, performance data, crash
  data (error events). No required-reason APIs, because it stores files, not `UserDefaults`, and reads no file
  timestamps or system boot time. Games still need no ATT prompt.
- **Lives in** `sdk/swift/`, with `Package.swift` at the **repository root** (SwiftPM fetches packages by URL and
  looks for it there) pointing at `sdk/swift/Sources/Maywind`. Platforms: iOS 15, macOS 12 (Catalyst included), tvOS 15, visionOS 1.

## Godot: addon `maywind`

```gdscript
# The plugin registers res://addons/maywind/maywind.gd as the autoload "Maywind" when you enable it.
Maywind.start({
	key = "pk_...",
	version = ProjectSettings.get_setting("application/config/version"),
	endpoint = "https://your-maywind.example",
}) # platform and runtime are detected; performance = false turns frame rate off

Maywind.progress("level-3", "complete", score)
Maywind.design("shop:open")
Maywind.purchase("coin_pack", 1.99, "USD")
Maywind.earn("coins", 50, "level_reward")
Maywind.spend("coins", 200, "powerup")
Maywind.ad("level_end", "show", "admob", 0.01)
Maywind.error("Boss fight crashed", "critical")

if not Maywind.config_loaded: await Maywind.config_ready  # first config download, or failure
var speed = Maywind.config("level6_wind_speed", 1.0) # the fallback if missing or a different type
Maywind.config_changed.connect(apply_settings)
Maywind.variant("level6_difficulty")              # null when not running

Maywind.opt_out(true)
```

- **GDScript, not a GDExtension.** It runs on every export target, the web included, with no native binary per
  platform to build and ship. A GDExtension over the Rust crate would be faster to keep in step but would lose the
  web export and add a build matrix; GDScript is the better trade for a library this size.
- **Statuses are strings**, as in TS (`"complete"`, `"show"`), checked by the ported `problem()`. `start`, not
  `init` (`_init` is GDScript's constructor), and signals for `ready`/`onConfig`, because `ready` is already a
  signal every Node has.
- **Godot APIs only:** `HTTPRequest` (fetch on the web), `FileAccess`, `JSON`, `Crypto.generate_random_bytes`.
- **C# projects** reach it as a node (`GetNode("/root/Maywind").Call("design", "shop:open")`). A typed C#
  wrapper comes when a C# game asks.
- **Godot 3 isn't covered**: the web feature tags and the APIs above are Godot 4.
- **Lives in** `sdk/godot/addons/maywind/` (`plugin.cfg`, `maywind.gd`, `plugin.gd`), published to the Godot
  Asset Library. Formatted with `gdformat` (tabs, its default).

## C++: header over the Rust crate

```cpp
#include <maywind.hpp>

maywind::init("pk_...", "1.0.0", "https://your-maywind.example"); // false only for an empty key or version

maywind::progress("level-3", maywind::Progress::Complete, score);
maywind::design("shop:open");
maywind::purchase("coin_pack", 1.99, "USD");
maywind::earn("coins", 50, "level_reward");
maywind::spend("coins", 200, "powerup");
maywind::ad("level_end", maywind::AdAction::Show, "admob", 0.01);
maywind::error("Boss fight crashed", maywind::Severity::Critical);

maywind::wait_ready(std::chrono::seconds(2));
double speed = maywind::config("level6_wind_speed", 1.0); // overloads for double, int64_t, bool, std::string
maywind::on_config([] { reload_settings(); });          // on the SDK thread
std::optional<std::string> v = maywind::variant("level6_difficulty");

maywind::frame(); maywind::pause(); maywind::resume(); maywind::shutdown(); maywind::opt_out(true);
```

- **Why not a C++ port.** C++ has no HTTP, TLS or JSON in its standard library. A port would need libcurl (painful
  on Windows and mobile) or each OS's own HTTP API, plus a JSON parser, and would be a fourth implementation to
  keep in step. Over the Rust crate, C++ gets the tested code, can't drift from it, and its contract test only has
  to check the binding.
- **The layers, as built:** a small crate of its own, `sdk/cpp` (`maywind-c`, `crate-type = ["staticlib"]`), exports
  `extern "C"` functions over the Rust crate's public API, so the Rust crate itself needs no feature or build type
  for C. Strings go in NUL-terminated and come out through a buffer the caller passes; an optional number is a
  pointer or NULL; `on_config` takes a function pointer and a `void*`. `sdk/cpp/include/maywind.h` is written by
  hand rather than generated by `cbindgen` (one tool fewer), and the binding tests call every function in it, from
  C++ and from C. `sdk/cpp/include/maywind.hpp` is a header-only C++17 wrapper: `std::string` in, `std::optional`
  out, typed `config` overloads, a `std::function` behind `on_config` (never freed, so a call under way can't
  outlive it). Static only: a `cdylib` wouldn't reliably export a dependency's symbols. The C header alone serves C,
  C#, Zig, Odin and anything else with a C FFI. `CMakeLists.txt` takes a prebuilt library, or builds it with cargo.
- **This is the part that isn't easy: shipping binaries.** C++ developers won't install cargo, so every release
  attaches prebuilt static libraries: Windows x64 and arm64 (MSVC), macOS universal, Linux x64 and arm64 (glibc),
  an iOS XCFramework, Android arm64-v8a, armeabi-v7a and x86_64 (`cargo-ndk`). A tag-triggered release workflow
  builds them; a CMake package (`find_package(maywind)`, or `FetchContent` of the release archive) finds the right
  one.
- **Not covered: consoles.** Switch, PlayStation and Xbox are where C++ is the only choice, and Rust has no public
  targets for them; their SDKs are under NDA anyway. A console game needs a port on the console's own HTTP API,
  checked against `contract.json` like the others. Unreal also isn't covered: a plugin over this library is
  possible, but Unreal developers expect Unreal's own HTTP module and a source plugin.

## Tests and checks

Same rules as the rest of the repo: written test first, unit and e2e apart, hot paths above 75%.

- **Contract, all three:** `contract.json` is checked against `wire.ts` and the built TS SDK (stale file, missing
  API row), and against each port (constants, value sets, cases, and the API test that calls every row). This is
  what makes a TS-only change fail.
- **Unit, Rust:** queue, retry, opt-out, sessions and storage run against a fake server on `std::net::TcpListener`
  in the test, so the SDK needs no transport trait.
- **Unit, Swift:** the same, with HTTP faked by a `URLProtocol` subclass (the standard seam, no SDK change).
- **Unit, Godot:** a headless Godot runs `sdk/godot/test/run.gd`, with a `TCPServer` node as the fake server.
- **Unit, C++:** the binding only (every row of the API table, strings across the boundary, the callback, the C
  header compiled as C); the behaviour is Rust's and tested there.
- **E2E:** `test/e2e/native.test.ts` serves the Worker on a local port (in Node, on local D1 and KV, as the unit
  tests run it), runs each port's smoke program against it (`cargo run --example smoke`, `swift run MaywindSmoke`,
  a headless Godot script, a CMake-built binary), and reads the events back from the database. A port whose
  toolchain is missing is skipped by name, except when `MAYWIND_REQUIRE_NATIVE` is "true", as in CI when an SDK changed.
- **Coverage, as built:** the thresholds sit in the CI jobs rather than in `hot-paths.c8.json` (c8 reads only
  JavaScript): `cargo llvm-cov --fail-under-lines 75 --fail-under-functions 75`, and a `jq` check of the report
  `swift test --enable-code-coverage` writes. Neither toolchain measures branches on stable. At the time of
  building, `lib.rs` had 93% of lines and 91% of functions, `Maywind.swift` 95% and 89%. GDScript has no maintained
  coverage tool, so the Godot port's coverage isn't measured: the contract cases and its tests are all that stand
  behind it, and that is a gap.
- **CI:** `rust` (fmt, clippy, tests, coverage, and clippy on the C ABI), `swift` on Linux (Foundation's
  `URLSession` runs there; the UIKit and AppKit parts are compiled out), `godot` (Godot pinned by version and
  SHA-256, gdformat, gdlint, tests) and `cpp` (cargo through CMake, `ctest`), all on ubuntu, and the main job runs
  every smoke program. One `apple` job runs the tests on macOS and builds for iOS, tvOS and visionOS. Every job runs
  on pull requests, so no package merges untested. On pushes to `main` they run only when the TS SDK, the contract or
  a port changed since the last commit that passed: an admin fix has nothing to tell them, and macOS runners are slow
  to get.
  `sdk-release.yml` builds the C/C++ static libraries on `sdk-v*` tags.
- The existing check that fails on a checked-in `.js` file stays as it is: none of these are JavaScript.

## Order of work (done)

1. The contract, in TS only: constants into `wire.ts`; platform and runtime with their detection in the TS SDK;
   the Worker, schema, metrics, API, MCP and admin changes listed above; `scripts/contract.ts`,
   `sdk/contract.json` and its TS tests; the rule in `AGENTS.md`. Lands first, because everything after it is
   checked against it.
2. Rust crate with its contract, API and unit tests, then its e2e smoke test.
3. Swift package, privacy manifest, the same tests.
4. Godot addon, the same tests.
5. The C ABI crate, `maywind.h`, `maywind.hpp`, the binding tests, then the release workflow and CMake build.
6. README "Use the SDK" gets a tab per SDK; the admin Setup page links them; the MCP setup hint in
   `src/mcp.ts` mentions them.

Left out until asked: Rust panic hook that records a critical error, Swift crash capture (Swift traps can't be
caught in process), Android/Kotlin, Unity (C#, could sit on the C header), Unreal, consoles, Godot 3, a typed
Godot C# wrapper.
