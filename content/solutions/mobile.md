---

title: Mobile games
description: Track iOS and Android games with the TypeScript SDK in Capacitor, the Swift SDK for native iOS, or the Rust, Godot and C++ SDKs.
section: Solutions
order: 2
---

Pick the SDK that matches how your game is built. They all send the same events and share one contract.

| Your game is built with                        | Use                |
| ---------------------------------------------- | ------------------ |
| Capacitor (a web game in a native shell)       | The TypeScript SDK |
| Swift, on iOS, iPadOS, macOS, tvOS or visionOS | The Swift SDK      |
| Godot 4.2 or newer                             | The Godot SDK      |
| Rust (Bevy and others) on iOS or Android       | The Rust SDK       |
| C or C++                                       | The C and C++ SDK  |

There is no Kotlin or Java SDK yet. For a native Android game, use Godot, Rust or C++.

## Capacitor

The TypeScript SDK detects a page inside Capacitor's native shell, so it reports `ios` or `android` and the runtime
`app`. Install it as on the [web](/solutions/web/). Events queue in `localStorage` and survive being offline.

## Swift

Add the package from the [Maywind repository]({{fact:repository}}) with Swift Package Manager. It needs iOS 15, macOS 12, tvOS 15 or visionOS 1, and
ships a privacy manifest. Swift hears about the app going to the background by itself.

```swift
try Maywind.start(key: "pk_...", version: "1.0.0", endpoint: URL(string: "https://your-maywind.example")!)
Maywind.progress("level-3", .complete, value: 980)
let speed = Maywind.config("level6_wind_speed", default: 1.0)
```

## What is detected for you

The OS and `app` or `browser`. The SDKs put only those words in their events, never a user agent, an IP address or a device id.
Players can opt out in your game, and `installId()` lets them ask for erasure.

## Store privacy forms

Maywind's SDKs read no device id, and their events hold no device id, IP address or user agent. In a web view, the TypeScript SDK
reads the user agent on the device to find the OS. Your store listing's privacy answers depend on your
whole game, so check them against everything else it does. This page is not legal advice.

## Keep reading

- [Choosing an SDK](/docs/choosing-an-sdk/) and the [SDK docs](/docs/sdks/)
- [Privacy and opt-out](/docs/privacy-and-opt-out/)
- [COPPA](/trust/coppa/) for games aimed at children
