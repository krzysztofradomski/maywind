---

title: Native engines
description: SDKs for Godot, Rust (Bevy, macroquad, Fyrox), Swift and C or C++ that follow the same contract as the web SDK. They keep the queue on disk.
section: Solutions
order: 4
---

Four SDKs cover native games. Each one is a port of the TypeScript SDK, checked against it by its own tests, so a native
game and a web game report the same way.

| SDK       | For                                                             | Needs                                                 |
| --------- | --------------------------------------------------------------- | ----------------------------------------------------- |
| Godot     | Godot 4.2 or newer, every export target, the web included       | Copy the add-on into your project                     |
| Rust      | Bevy, macroquad, Fyrox and custom engines on desktop and mobile | Rust 1.85                                             |
| Swift     | iOS, iPadOS, macOS, tvOS and visionOS                           | Swift Package Manager                                 |
| C and C++ | SDL, raylib and anything with a C FFI                           | CMake, or a prebuilt library from an `sdk-v*` release |

## Examples

```cpp
maywind::init("pk_...", "1.0.0", "https://your-maywind.example");
maywind::progress("level-3", maywind::Progress::Complete, 980);
double speed = maywind::config("level6_wind_speed", 1.0);
maywind::shutdown(); // before exit
```

The C++ wrapper (`maywind.hpp`, C++17) sits over the Rust SDK and is linked as a static library. Prebuilt libraries for
Windows, macOS, Linux, iOS and Android are attached to each [`sdk-v*` release]({{fact:repository}}/releases/latest).

## What is the same, and what differs

All native SDKs queue events on disk, send them in batches every 10 seconds, cache the remote config, detect the OS and
keep the install id, the opt-out and the queue between launches. A native game tells the Rust and C++ SDKs when it goes
to the background and when it quits. Swift and Godot hear that from the app themselves.

A port may add what its platform needs and leave out what it can't do, such as web vitals. It never adds an event type,
field or rule of its own.

## Keep reading

- [The SDKs](/docs/sdks/) and [choosing an SDK](/docs/choosing-an-sdk/)
- [Design notes]({{fact:repository}}/blob/main/sdk/NATIVE.md) for the native SDKs
- [PC and Steam](/solutions/pc-steam/) and [mobile](/solutions/mobile/)
