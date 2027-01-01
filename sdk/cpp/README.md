# Maywind for C and C++

Game analytics, remote config and A/B tests for a [Maywind](../../README.md) server you run yourself. For custom
engines, SDL, raylib and anything else in C or C++ on Windows, macOS, Linux, iOS and Android; the C header serves
C#, Zig, Odin and any language with a C FFI too. It is the [Rust SDK](../rust/README.md) behind a C ABI, linked as a
static library, so it behaves exactly as that does; what all the SDKs share is in [../README.md](../README.md).

## Install

**Prebuilt.** Each `sdk-v*` [release on GitHub](https://github.com/krzysztofradomski/maywind/releases/latest) has an archive per platform, `maywind-cpp-<platform>.tar.gz`
(`include/`, `lib/`, `CMakeLists.txt`):
Linux x86_64 and arm64, Windows x86_64 and arm64 (MSVC), macOS universal, an iOS XCFramework, and Android
(`arm64-v8a`, `armeabi-v7a`, `x86_64`). With CMake:

```cmake
set(MAYWIND_LIBRARY ${CMAKE_SOURCE_DIR}/third_party/maywind/lib/libmaywind_c.a) # maywind_c.lib on Windows
add_subdirectory(third_party/maywind)
target_link_libraries(game PRIVATE maywind::maywind)
```

Without CMake: add `include/` to the include path, link the library, and the system libraries Rust's standard library
needs (`dl`, `m`, `pthread` on Linux; `iconv` on macOS; `ws2_32 userenv ntdll bcrypt advapi32 synchronization` on
Windows).

**From source**, which needs cargo: leave `MAYWIND_LIBRARY` unset and `add_subdirectory(path/to/sdk/cpp)` builds the
library with cargo.

C++17 for `maywind.hpp`; `maywind.h` is plain C.

## Start

```cpp
#include <maywind.hpp>

maywind::init("pk_...", "1.0.0", "https://your-maywind.example"); // key, version, endpoint
// a fourth argument sets the data folder; required on Android (the app's files directory)
```

`init` returns `false`, and nothing is sent, when the key, version or endpoint is empty or there is no folder to use. It
runs once; later calls do nothing. An empty data folder means the OS's app-data folder
(`%APPDATA%`, `~/Library/Application Support`, `$XDG_DATA_HOME` or `~/.local/share`, then `maywind/<key>`). Calls
before `init` do nothing. Every function is safe to call from any thread.

## Events

```cpp
maywind::progress("level-3", maywind::Progress::Start);
maywind::progress("level-3", maywind::Progress::Complete, score); // Start | Complete | Fail, optional number
maywind::design("shop:open");                                    // a custom event, optional number
maywind::purchase("coin_pack", 1.99, "USD", "shop");             // real money: amount, ISO currency, where
maywind::earn("coins", 50, "level_reward");                      // in-game currency in
maywind::spend("coins", 200, "powerup");                         // and out
maywind::ad("level_end", maywind::AdAction::Show, "admob", 0.01); // Show | Click | Reward | Fail
maywind::error("Boss fight crashed", maywind::Severity::Critical); // Info | Warning | Error | Critical
```

Names are letters, digits and `_ . : / -`, up to 64 characters; an event that breaks a rule is dropped. Error
messages are cut to 300 characters and written to disk at once.

## Errors

```cpp
maywind::error("Boss fight crashed", maywind::Severity::Critical, nullptr, "at spawn\n\tat boss");
maywind::capture_panics(); // opt in once; later calls do nothing
```

`error(message, severity, fields, detail)` keeps fields third and adds optional detail fourth (default
`std::nullopt`). Detail keeps newlines and tabs, turns CRLF, CR and Unicode line separators into newlines,
replaces other control characters with spaces, then cuts to 4000 Unicode scalars. Absent and empty detail are
omitted. Errors are written to disk at once.

In C, pass a NUL-terminated UTF-8 detail string, or `NULL` as the new fourth argument:

```c
maywind_error("Boss fight crashed", MAYWIND_CRITICAL, NULL, "at spawn\n\tat boss");
maywind_capture_panics();
```

Both capture functions install the Rust SDK's panic hook. It reports Rust panic messages as critical errors with
a forced backtrace, makes a best-effort disk save for the next launch, then calls the previous hook. It respects
opt-out, skips busy SDK locks and tolerates failed writes; it does not send synchronously. A panic cannot unwind
across the C boundary: `maywind_capture_panics` covers Rust panics inside the maywind library only, not C++ exceptions,
signals or native crashes. The previous hook keeps its own behavior, including terminating the process.

Before queueing, the message and detail lose URL query strings and fragments, and home-folder names become `~`; the Worker does the same again. Errors with the same message and first frame of your own code share a fingerprint in the admin.

## Event fields

Each C++ event call takes an optional `const maywind::Fields*` (defaults to `nullptr`); `error` takes detail after it:

```cpp
maywind::Fields fields;
fields.str("hero", "mage").num("lvl", 3).boolean("boss", true);
maywind::design("pick", std::nullopt, &fields);
```

The builder owns its handle and can be moved. Fields are copied during the event call, so the builder can be
reused or destroyed afterwards. Up to 16 names follow the event name rule; values are strings, finite numbers or
booleans. Invalid fields drop the event with a warning. Strings are sent unchanged for the Worker to clean and
limit to 100 characters.

In C, use `maywind_fields_new`, `maywind_fields_str`, `maywind_fields_num`, `maywind_fields_bool` and
`maywind_fields_free`. Setters copy strings and replace values with the same name. Every C event takes
`const maywind_fields*`; pass `NULL` for none. `maywind_error` takes optional detail after fields. Do not mutate or free a handle while another thread uses it:

```c
maywind_fields *fields = maywind_fields_new();
maywind_fields_str(fields, "hero", "mage");
maywind_design("pick", NULL, fields);
maywind_fields_free(fields);
```

## Remote config and A/B tests

```cpp
maywind::wait_ready(std::chrono::seconds(2));             // true once the first download finished or failed
double speed = maywind::config("level6_wind_speed", 1.0); // double, int, int64_t, bool, std::string, const char*
int lives = maywind::config("lives", 3);
std::string title = maywind::config("title", "Paper Kites");
auto listener = maywind::on_config([] { reload_settings(); }); // runs on the SDK's thread
listener.stop();
std::optional<std::string> v = maywind::variant("level6_difficulty");
```

A value of another type than the fallback (`1.5` for an `int`) gives the fallback back. `on_config` runs on the SDK's
own thread: hand the news to your game loop rather than touching game state there. The function is kept for the
life of the program, even after `stop`, so a call already under way can't outlive it.

## A new game key

When the game gets a new key, name its earlier keys before `init`, newest first, so players keep their install id and
opt-out. It isn't needed with a `data_dir` of your own.

```cpp
maywind::add_previous_key("pk_old"); // C: maywind_add_previous_key
maywind::init("pk_new", "1.1.0", "https://your-maywind.example");
```

## Tell it what the game is doing

```cpp
maywind::pause();    // the window lost focus or the app went to the background
maywind::resume();   // it's back; after more than 5 minutes away, a new session starts and the config is downloaded again
maywind::frame();    // once per frame, if you want frame rate on the Performance dashboard
maywind::playable(); // the game can be played: sends the time since init as `boot`, once per session
maywind::memory(412.5); // resident memory in MB; sampled every 60 seconds on Linux and Android, not on Apple or Windows
// maywind::set_auto_memory(false) before init turns the 60-second sampling off (after init it has no effect)
// call memory() occasionally, for example per level, not every frame
maywind::shutdown(); // before exit: ends the session and sends, waiting at most 2 seconds
maywind::flush();    // send now and wait for the replies
maywind::opt_out(true); // stop sending and drop the queue, remembered; opt_out(false) starts again
maywind::is_opted_out();
maywind::install_id(); // this install's id (std::optional), sent with every batch; C: maywind_install_id(out, cap)
```

Show `install_id()` where a player can copy it, so they can ask you to erase their data: the game's Setup page in
the admin erases an install by it.

Each queued event gets `n`, its number within its session (0, then +1), so a batch sent again is stored once. Batches say `cpp/<this library's version>`, which the Health card on the Setup page shows. A process that forks after `init` shares its parent's session: call `init` after forking.

Sending, storage, retries and platform detection are the Rust SDK's: see [its README](../rust/README.md#what-it-does-by-itself).

## C

`maywind.h` has the same calls with a `maywind_` prefix. Strings go in as NUL-terminated UTF-8 and need only last for
the call; `NULL` where a parameter is optional. An optional number is a pointer to it, or `NULL`. Strings come out
through a buffer you pass: the function returns the bytes it needs with the NUL (0 for none) and writes only when the
buffer is big enough.

```c
double score = 980;
maywind_init("pk_...", "1.0.0", "https://your-maywind.example", NULL); /* 0 when started */
maywind_progress("level-3", MAYWIND_COMPLETE, &score, NULL);
maywind_design("shop:open", NULL, NULL);

double speed = 1.0;
maywind_config_double("level6_wind_speed", &speed); /* left as it is when not set */
char variant[64];
if (maywind_variant("level6_difficulty", variant, sizeof variant) > 0) { /* variant holds it */ }
maywind_shutdown();
```

## Developing it

```sh
cmake -S sdk/cpp -B sdk/cpp/build -DMAYWIND_TESTS=ON
cmake --build sdk/cpp/build
ctest --test-dir sdk/cpp/build        # the binding through maywind.hpp, and maywind.h compiled as C
sdk/cpp/build/maywind_smoke           # what test/e2e/native.test.ts runs against the Worker
(cd sdk/cpp && cargo clippy --release -- -D warnings)
```

`src/lib.rs` is the C ABI (the `maywind-c` crate, a static library over `../rust`). `tests/api.cpp` calls every
function the contract's API table gives C++; the behaviour itself is tested in the Rust crate.
`.github/workflows/sdk-release.yml` builds the prebuilt libraries when a `sdk-v*` tag is pushed, or
adds them to a release that exists: `gh workflow run sdk-release.yml -f tag=sdk-v1.0.0`. It signs what it builds; check a
download with `gh attestation verify <file> --repo krzysztofradomski/maywind`. The files first
published with `sdk-v1.0.0` are not signed.
