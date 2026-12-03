// Every call in the API table of sdk/contract.json, through the package's public API. A missing one doesn't compile;
// test/unit/contract.test.ts checks this file names each of them.

import Foundation
import Maywind
import Testing

@Test func everyCallInTheAPITable() async throws {
	// Calls before start do nothing.
	Maywind.design("too_early")
	#expect(Maywind.config("speed", default: Double(1)) == 1)

	let dir = FileManager.default.temporaryDirectory.appendingPathComponent("maywind-swift-api-\(UUID().uuidString)")
	#expect(throws: Maywind.StartError.self) { try Maywind.start(key: "", version: "1") }
	// Nothing listens there: everything stays queued.
	let nowhere = URL(string: "http://127.0.0.1:9")!
	try Maywind.start(key: "pk_api", version: "1.0.0", endpoint: nowhere, performance: false, dataDirectory: dir)
	try Maywind.start(key: "pk_other", version: "9.9.9", endpoint: nowhere)  // ignored
	await Maywind.ready()  // a failed download counts as done

	Maywind.progress("level-1", .start)
	Maywind.progress("level-1", .complete, value: 980)
	Maywind.design("shop:open")
	Maywind.purchase("coin_pack", amount: 1.99, currency: "usd", place: "shop")
	Maywind.earn("coins", 50, from: "level_reward")
	Maywind.spend("coins", 20)
	Maywind.ad("level_end", .reward, network: "admob", revenue: 0.01)
	Maywind.error("Boss fight crashed", severity: .critical)
	Maywind.onConfig {}.stop()
	#expect(Maywind.config("missing", default: Int(7)) == 7)
	#expect(Maywind.variant("nothing_running") == nil)
	await Maywind.flush()
	#expect(!Maywind.isOptedOut())
	Maywind.optOut(true)
	#expect(Maywind.isOptedOut())
	Maywind.optOut(false)
	#expect(FileManager.default.fileExists(atPath: dir.appendingPathComponent("mw_id").path))
}
