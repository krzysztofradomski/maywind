// Every call in the API table of sdk/contract.json, through the package's public API. A missing one doesn't compile;
// test/unit/contract.test.ts checks this file names each of them.

import Foundation
import Maywind
import Testing

#if canImport(ObjectiveC)
	// unchecked: all counter access is guarded by its own lock.
	final class ExceptionCounter: @unchecked Sendable {
		private let lock = NSLock()
		private var count = 0
		func increment() { lock.withLock { count += 1 } }
		var value: Int { lock.withLock { count } }
	}
	let chainedExceptions = ExceptionCounter()
#endif

@Test func everyCallInTheAPITable() async throws {
	// Calls before start do nothing.
	Maywind.design("too_early")
	#expect(Maywind.config("speed", default: Double(1)) == 1)
	#expect(Maywind.installId() == nil)

	let dir = FileManager.default.temporaryDirectory.appendingPathComponent("maywind-swift-api-\(UUID().uuidString)")
	// Nothing listens there: everything stays queued.
	let nowhere = URL(string: "http://127.0.0.1:9")!
	#expect(throws: Maywind.StartError.self) { try Maywind.start(key: "", version: "1", endpoint: nowhere) }
	try Maywind.start(
		key: "pk_api", version: "1.0.0", endpoint: nowhere, performance: false, dataDirectory: dir,
		previousKeys: ["pk_before"])
	try Maywind.start(key: "pk_other", version: "9.9.9", endpoint: nowhere)  // ignored
	await Maywind.ready()  // a failed download counts as done

	Maywind.progress("level-1", .start)
	let fields: [String: MaywindField] = [
		"hero": .string("mage"), "lvl": .number(3), "boss": .bool(true),
	]
	Maywind.progress("level-1", .complete, value: 980, fields: fields)
	Maywind.design("shop:open", fields: fields)
	Maywind.purchase("coin_pack", amount: 1.99, currency: "usd", place: "shop", fields: fields)
	Maywind.earn("coins", 50, from: "level_reward", fields: fields)
	Maywind.spend("coins", 20, fields: fields)
	Maywind.ad("level_end", .reward, network: "admob", revenue: 0.01, fields: fields)
	Maywind.error("Boss fight crashed", severity: .critical, fields: fields, detail: "at boss()")

	Maywind.onConfig {}.stop()
	#expect(Maywind.config("missing", default: Int(7)) == 7)
	#expect(Maywind.variant("nothing_running") == nil)
	await Maywind.flush()
	let saved = try Data(contentsOf: dir.appendingPathComponent("mw_q"))
	let events = try JSONSerialization.jsonObject(with: saved) as! [[String: Any]]
	for e in events.suffix(7) {
		let sent = e["fields"] as! [String: Any]
		#expect(sent["hero"] as? String == "mage")
		#expect(sent["lvl"] as? Double == 3 && sent["boss"] as? Bool == true)
	}
	// Words of "a" plus a combining mark: the cut counts scalars, and the text has spaces so the partial-token drop keeps it.
	let combining = String(repeating: "a\u{301} ", count: 300)
	Maywind.error(combining)
	let bounded = try JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("mw_q"))) as! [[String: Any]]
	let message = bounded.last!["name"] as! String
	#expect(message.unicodeScalars.count == 300)
	#expect(message == String(String.UnicodeScalarView(combining.unicodeScalars.prefix(300))))
	#if canImport(ObjectiveC)
		let previous = NSGetUncaughtExceptionHandler()
		NSSetUncaughtExceptionHandler { _ in chainedExceptions.increment() }
		Maywind.captureExceptions()
		Maywind.captureExceptions()
		let exception = NSException(name: .init("BossException"), reason: "missing enemy", userInfo: nil)
		NSGetUncaughtExceptionHandler()?(exception)
		#expect(chainedExceptions.value == 1, "the previous handler runs once after two installs")
		let captured = try JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("mw_q"))) as! [[String: Any]]
		#expect(captured.last?["name"] as? String == "BossException: missing enemy")
		#expect(captured.last?["status"] as? String == "critical")
		NSSetUncaughtExceptionHandler(previous)
	#endif
	Maywind.playable()
	Maywind.memory(256)
	#expect(!Maywind.isOptedOut())
	Maywind.optOut(true)
	#expect(Maywind.isOptedOut())
	// The id every batch carries, kept on disk, and the same while opted out.
	let id = try #require(Maywind.installId())
	#expect(id.count == 32)
	let kept = try String(contentsOf: dir.appendingPathComponent("mw_id"), encoding: .utf8)
	#expect(kept.trimmingCharacters(in: .whitespacesAndNewlines) == id)
	Maywind.optOut(false)
	#expect(FileManager.default.fileExists(atPath: dir.appendingPathComponent("mw_id").path))
}
