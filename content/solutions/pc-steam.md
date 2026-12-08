---

title: PC and Steam games
description: Track desktop games on Windows, macOS and Linux, shipped on Steam or elsewhere, with the TypeScript SDK in Electron or Tauri, or a native SDK.
section: Solutions
order: 3
---

A desktop game reports the same events as a web game. Which SDK you use depends on how the game is built.

| Your game is built with                | Use                |
| -------------------------------------- | ------------------ |
| Electron                               | The TypeScript SDK |
| Tauri                                  | The TypeScript SDK |
| Godot                                  | The Godot SDK      |
| Rust (Bevy, macroquad, Fyrox)          | The Rust SDK       |
| C or C++ (SDL, raylib, custom engines) | The C and C++ SDK  |

Maywind has no Steam-specific integration. It does not read Steam accounts, and a game on Steam reports like any other
desktop game.

## Electron and Tauri

The TypeScript SDK counts a page running in Electron, or in Tauri, as an `app`, and reports the OS (`windows`, `macos` or
`linux`). Add it as on the [web](/solutions/web/). Events are queued in `localStorage` and sent every 10 seconds.

```ts
maywind.init({ key: "pk_...", version: "1.0.0", endpoint: "https://your-maywind.example" });
maywind.progress("level-3", "start");
```

## Rust and Bevy

```rust
let mut options = maywind::Options::new("pk_...", "1.0.0");
options.endpoint = "https://your-maywind.example".into();
maywind::init(options)?;
maywind::progress("level-3", maywind::Progress::Complete, Some(980.0), None);
maywind::shutdown(); // before exit
```

The Rust SDK sends from a background thread, so calls return at once. It needs Rust 1.85. A native game tells it when it
goes to the background (`pause`, `resume`) and when it quits (`shutdown`).

## Godot

Copy `sdk/godot/addons/maywind` into your project and enable the plugin. It works on every export target.

```gdscript
Maywind.start({key = "pk_...", version = "1.0.0", endpoint = "https://your-maywind.example"})
Maywind.progress("level-3", "complete", 980)
```

## What is detected for you

The OS and `app`. Native SDKs also send boot time (from `init` to `playable()`) and memory use. Browser-only
measurements such as page load are not available outside a browser.

## Keep reading

- [Choosing an SDK](/docs/choosing-an-sdk/), [SDK docs](/docs/sdks/) and [offline and queues](/docs/offline-and-queues/)
- [Native engines](/solutions/native/)
- [Live demo](https://demo.maywind.app)
