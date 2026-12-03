// A game's whole life in a few lines, for test/e2e/native.test.ts: it sends to the Maywind at MAYWIND_ENDPOINT with
// the key MAYWIND_KEY, keeping its files in MAYWIND_DIR, and prints the variant it got.

import Foundation
import Maywind

let env = ProcessInfo.processInfo.environment
try Maywind.start(
	key: env["MAYWIND_KEY"]!,
	version: "2.0.0-swift",
	endpoint: URL(string: env["MAYWIND_ENDPOINT"]!)!,
	dataDirectory: URL(fileURLWithPath: env["MAYWIND_DIR"]!)
)
await Maywind.ready()
Maywind.progress("level-1", .complete, value: 980)
Maywind.design("smoke:swift")
Maywind.purchase("coin_pack", amount: 1.99, currency: "USD", place: "shop")
Maywind.earn("coins", 50, from: "level_reward")
Maywind.spend("coins", 20, on: "powerup")
Maywind.ad("level_end", .show, network: "admob", revenue: 0.01)
Maywind.error("Smoke test error", severity: .warning)
print("variant=\(Maywind.variant("smoke_test") ?? "")")
print("speed=\(Maywind.config("speed", default: 0.0))")
await Maywind.flush()
