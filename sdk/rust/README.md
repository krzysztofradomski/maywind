# Maywind for Rust

Game analytics, remote config and A/B tests for a [Maywind](../../README.md) server you run yourself. For Bevy,
macroquad, Fyrox and custom engines on Windows, macOS, Linux, iOS and Android (Bevy's mobile targets). A port of the
TypeScript SDK, held to its contract by this crate's tests; what all the SDKs share is in [../README.md](../README.md).

## Install

```toml
[dependencies]
maywind = { git = "https://github.com/krzysztofradomski/maywind" }
```

Cargo finds the crate in `sdk/rust`. It needs Rust 1.85 and depends on `ureq` (blocking HTTPS through rustls, with
its own root certificates), `serde_json`, `getrandom` and `log`. No async runtime: calls return at once and a
background thread sends.

Not for the browser: a Rust game compiled to WebAssembly should load the TypeScript SDK.

## Start

```rust
use maywind::{AdAction, Progress, Severity};

// the game's public key from the admin; the version: letters, digits and . _ + -, up to 32 characters
let mut options = maywind::Options::new("pk_...", env!("CARGO_PKG_VERSION"));
options.endpoint = "https://your-maywind.example".into(); // your deployment
maywind::init(options)?; // Options is non_exhaustive: set fields on it as above, never a struct literal
```

| Option           | Default                  | What it is                                                                                                                                                                                                                |
| ---------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`, `version` | required                 | As above                                                                                                                                                                                                                  |
| `endpoint`       | required                 | Your deployment                                                                                                                                                                                                           |
| `flush_interval` | 10 seconds               | How often queued events are sent                                                                                                                                                                                          |
| `data_dir`       | the OS's app-data folder | Where the queue, install id and cached config are kept: `%APPDATA%`, `~/Library/Application Support`, `$XDG_DATA_HOME` or `~/.local/share`, then `maywind/<key>`. **Required on Android**: pass the app's files directory |
| `previous_keys`  | none                     | For a build with a new key: the game's earlier keys, newest first, so players keep their install id and opt-out. Not used with `data_dir`                                                                                 |

`init` returns `Err(InitError)` when `key` or `version` is empty (`MissingKeyOrVersion`), when `endpoint` is empty
(`MissingEndpoint`), when there is no folder to use (`NoDataDir`, Android without `data_dir`) or when it can't be made
(`DataDir`); then nothing is sent and the game goes on. It runs once; later calls return `Ok` and do nothing. Calls
before `init` do nothing. Every function is safe to call from any thread.

## Events

```rust
maywind::progress("level-3", Progress::Start, None, None);
maywind::progress("level-3", Progress::Complete, Some(score), None); // Start | Complete | Fail, and an optional number
maywind::design("shop:open", None, None);                           // a custom event, with an optional number
maywind::purchase("coin_pack", 1.99, "USD", Some("shop"), None);    // real money: amount, ISO currency, where
maywind::earn("coins", 50.0, Some("level_reward"), None);           // in-game currency in
maywind::spend("coins", 200.0, Some("powerup"), None);              // and out
maywind::ad("level_end", AdAction::Show, Some("admob"), Some(0.01), None); // Show | Click | Reward | Fail
maywind::error("Boss fight crashed", Severity::Critical, None, None);     // Info | Warning | Error | Critical
```

Names are letters, digits and `_ . : / -`, up to 64 characters; an event that breaks a rule is dropped with a
`log::warn!`. Each queued event gets a number within its session (`n`: 0, then +1) that is kept if it is saved and
sent again, so the Worker stores a resent batch once. Error messages are cut to 300 characters and written to disk at once, so a crash right after doesn't
lose them.

## Errors

```rust
maywind::error("Boss fight crashed", Severity::Critical, None, Some("at spawn\n\tat boss"));
maywind::capture_panics(); // opt in once; later calls do nothing
```

`error(message, severity, fields, detail)` writes to disk at once. Detail keeps newlines and tabs, turns CRLF,
CR and Unicode line separators into newlines, replaces other control characters with spaces, then cuts to
4000 Unicode scalars. `None` and empty detail are omitted.

The panic hook reports the panic message at severity `Critical` with a forced Rust backtrace, then calls the
previous hook. It respects opt-out and makes a best-effort disk save for the next launch; a busy SDK lock or
failed write may prevent saving. It does not send synchronously or catch native crashes. The previous hook
keeps its own behavior, including terminating the process. Rust callers now pass `None` as the fourth argument
when they have no detail.

Before queueing, the message and detail lose URL query strings and fragments, and home-folder names become `~`;
the Worker does the same again. Errors with the same message and first frame of your own code share a fingerprint
in the admin.

## Event fields

Each event call takes `Option<&Fields>` (`None` for no fields); `error` takes optional detail after it:

```rust
let fields = maywind::Fields::from([
	("hero".into(), maywind::FieldValue::Str("mage".into())),
	("lvl".into(), maywind::FieldValue::Num(3.0)),
	("boss".into(), maywind::FieldValue::Bool(true)),
]);
maywind::design("pick", None, Some(&fields));
```

Fields are copied when queued. Up to 16 names follow the event name rule; values are strings, finite numbers or
booleans. Invalid fields drop the event with a warning. Strings are sent unchanged; the Worker removes control
characters and limits them to 100 characters.

## Remote config and A/B tests

```rust
maywind::wait_ready(Duration::from_secs(2));                 // true once the first download finished or failed
let speed: f64 = maywind::config("level6_wind_speed", 1.0);  // any serde type; the fallback if missing or another type
let lives: u32 = maywind::config("lives", 3);
let listener = maywind::on_config(|| reload_settings());     // runs on the SDK's thread
listener.stop();
maywind::variant("level6_difficulty");                       // Option<String>
```

`on_config` runs on the SDK's own thread, not your game loop's: set a flag or send on a channel, and act on it in a
system. Dropping the listener doesn't stop it; `stop` does.

## Tell it what the game is doing

A browser tells the TypeScript SDK when the page is hidden or closed. A native game has to say so:

```rust
maywind::pause();    // the window lost focus or the app went to the background
maywind::resume();   // it's back; after more than 5 minutes away, a new session starts and the config is downloaded again
maywind::frame();    // once per frame, if you want frame rate on the Performance dashboard
maywind::shutdown(); // before exit: ends the session and sends, waiting at most 2 seconds
```

`playable()` sends the milliseconds since `init` as the `boot` performance number, once per session; call it when
the game can be played. `memory(mb)` sends resident memory as `memory_mb`. The SDK also samples it every 60 seconds
while the game is in front on Linux and Android (from `/proc/self/status`; set `options.memory = false` on the
`Options::new(...)` you pass to `init` to turn that off). On macOS, iOS and Windows it sends nothing by itself, because reading memory there needs the `libc` or Windows
crates, which this crate doesn't depend on: call `memory(mb)` yourself. Call it occasionally (for example per level), not
every frame.

`pause` ends the session, reports frame rate (once there are 60 frames) and sends what is queued. Whatever
`shutdown` can't send in time is sent at the next launch. In Bevy, call `pause` and `resume` from the window focus
and `AppLifecycle` events, `frame` from a system in `Update`, and `shutdown` on `AppExit`.

## Sending, opting out

```rust
maywind::flush();              // send now and wait for the replies; what fails stays queued
maywind::opt_out(true);        // stop sending and drop the queue, remembered; opt_out(false) starts again
maywind::is_opted_out();
maywind::install_id();         // Some(this install's id), sent with every batch; None before init
```

Show `install_id()` where a player can copy it, so they can ask you to erase their data: the game's Setup page in
the admin erases an install by it.

## What it does by itself

- **Sending.** A thread named `maywind` downloads the config, then sends every `flush_interval` and whenever you
  call `pause`. A 5xx, a 429 or no network keeps the events for the next try; a 4xx is final and logged once.
- **Storage.** Files in the data folder: `mw_q` (the queue), `mw_id` (the install id), `mw_cfg` (the cached config),
  `mw_off` (opted out) and `mw_ab` (the variants last reported). Each is written through a temporary file and
  renamed, so a crash mid-write never damages it. The queue is written every send and on `pause`, `shutdown` and
  `error`, so a crash can lose up to one flush interval of other events.
- **Session and forks.** The session id is drawn when `init` runs. A process that forks after `init` shares its
  parent's session, so two processes would number their events from the same place and one could hide the other's:
  start Maywind after forking, in each process that should report.
- **SDK id.** Each batch says `rust/<this crate's version>`, so the Health card on the Setup page can show it.
- **Platform.** The OS it was compiled for: `windows`, `macos` (Mac Catalyst too), `linux` (the Steam Deck too),
  `ios`, `android`, `tvos`, `visionos`, or `other`. The runtime is always `app`.

## Developing it

```sh
cargo test                              # the contract (../contract.json), behaviour against a fake server, the API
cargo clippy --all-targets -- -D warnings
cargo fmt --check                       # tabs, 120 columns (rustfmt.toml)
cargo run --example smoke               # what test/e2e/native.test.ts runs against the Worker
```

`src/tests.rs` checks every constant and case in `../contract.json`; `tests/api.rs` calls every function the
contract's API table gives Rust. CI also holds `src/lib.rs` to 75% of lines and functions (`cargo llvm-cov`). The C
and C++ SDK in `../cpp` is this crate behind a C ABI.
