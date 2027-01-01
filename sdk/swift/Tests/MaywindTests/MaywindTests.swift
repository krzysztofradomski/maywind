// The package against sdk/contract.json (written from the TS SDK), then its behaviour against a fake server: what it
// sends, keeps, retries, drops and remembers.

import Foundation
import Testing

@testable import Maywind

#if canImport(FoundationNetworking)
	import FoundationNetworking
#endif

// nonisolated(unsafe): read only, never written after it loads.
nonisolated(unsafe) let contract: [String: Any] = {
	let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
		.appendingPathComponent("../../../contract.json").standardized
	let data = try! Data(contentsOf: url)
	return try! JSONSerialization.jsonObject(with: data) as! [String: Any]
}()

/// An event as the contract writes it.
func event(_ json: [String: Any]) -> Event {
	Event(
		json["type"] as! String, name: json["name"] as? String, status: json["status"] as? String,
		value: (json["value"] as? NSNumber)?.doubleValue, item: json["item"] as? String,
		currency: json["currency"] as? String, detail: json["detail"] as? String)
}

// MARK: - The contract

@Test func theConstantsAreTheContracts() {
	let paths = contract["paths"] as! [String: String]
	#expect(paths["events"] == Contract.eventsPath)
	#expect(paths["config"] == Contract.configPath)
	#expect(contract["maxEvents"] as? Int == Contract.maxEvents)
	#expect(contract["maxQueue"] as? Int == Contract.maxQueue)
	#expect(contract["maxBatchBytes"] as? Int == Contract.maxBatchBytes)
	#expect(contract["maxQueueBytes"] as? Int == Contract.maxQueueBytes)
	#expect(contract["maxMessage"] as? Int == Contract.maxMessage)
	#expect(contract["maxDetail"] as? Int == Contract.maxDetail)
	#expect(contract["maxFields"] as? Int == Contract.maxFields)
	#expect(contract["maxFieldText"] as? Int == Contract.maxFieldText)
	#expect(contract["flushIntervalMs"] as? Double == Contract.flushInterval * 1000)
	#expect((contract["newSessionAfterMs"] as? NSNumber)?.int64Value == Contract.newSessionAfterMs)
	#expect(contract["retryMaxMs"] as? Double == Contract.retryMax * 1000)
	#expect(contract["eventTypes"] as? [String] == Contract.eventTypes)
	#expect(contract["named"] as? [String] == Contract.named)
	#expect(contract["status"] as? [String: [String]] == Contract.status)
	let storage = contract["storage"] as! [String: String]
	#expect(
		[storage["queue"], storage["install"], storage["optOut"], storage["config"], storage["ab"]]
			== [Contract.queueFile, Contract.installFile, Contract.optOutFile, Contract.configFile, Contract.abFile])
	#expect(storage["seq"] == nil && contract["seqStart"] == nil)
	#expect(contract["seqRule"] as? String == "0 at the start of a session, +1 per event")
	#expect((contract["platforms"] as! [String]).contains(Contract.platform))
	#expect((contract["runtimes"] as! [String]).contains(Contract.runtime))
}

/// SDK_ID of sdk/wire.ts, from the pattern the contract carries.
func isSdkId(_ id: String) -> Bool {
	let pattern = (contract["sdkId"] as! [String: Any])["pattern"] as! String
	return id.range(of: pattern, options: .regularExpression) != nil
}

@Test func theSDKIdAgreesWithTheContractAndTheREADME() throws {
	let cases = (contract["sdkId"] as! [String: Any])["cases"] as! [[String: Any]]
	#expect(!cases.isEmpty)
	for c in cases { #expect(isSdkId(c["input"] as! String) == (c["expect"] as! Bool), "\(c["input"]!)") }
	#expect(isSdkId(Contract.sdkId))
	let readme = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
		.appendingPathComponent("../../README.md").standardized
	#expect(try String(contentsOf: readme, encoding: .utf8).contains("SDK version: **\(Contract.sdkVersion)**"))
}

@Test func itJudgesEveryEventAsTheTSSDKDoes() {
	let cases = contract["problem"] as! [[String: Any]]
	#expect(cases.count >= 30)
	for c in cases {
		let raw = c["event"] as! [String: Any]
		var e = event(raw)
		var got: String?
		if let n = raw["n"] {
			// A number that is not a whole, non-negative one (-1, 1.5, "1", null) has no place in the typed event.
			if let number = n as? NSNumber, number.int64Value >= 0, Double(number.int64Value) == number.doubleValue {
				e.n = number.int64Value
				got = problem(e)
			} else {
				got = "bad n"
			}
		} else if let detail = raw["detail"], !(detail is String) {
			// The typed event decoder must refuse non-string detail.
			let data = try! JSONSerialization.data(withJSONObject: raw)
			// Optional decoding treats null as absent; reject explicit null at the raw wire boundary.
			if !(detail is NSNull) {
				#expect(throws: (any Error).self) { try JSONDecoder().decode(Event.self, from: data) }
			}
			got = raw["type"] as? String == "error" ? "bad detail" : "detail is only for errors"
		} else if let fields = raw["fields"] {
			// The typed API cannot construct null, arrays or nested values: its decoder must refuse them.
			do {
				let data = try JSONSerialization.data(
					withJSONObject: fields, options: .fragmentsAllowed)
				e.fields = try JSONDecoder().decode([String: MaywindField].self, from: data)
				got = problem(e)
			} catch {
				got = "bad field value"
			}
		} else {
			got = problem(e)
		}
		#expect(got == c["expect"] as? String, "\(raw)")
	}
	// What JSON can't carry.
	for v in [Double.nan, .infinity, -.infinity] {
		#expect(problem(Event("design", name: "x", value: v)) == "bad value")
	}
	#expect(problem(Event("error", name: "\u{FEFF}\u{2028}")) == "bad error message")
}

@Test func itPicksTheVariantTheTSSDKPicks() throws {
	for c in contract["assign"] as! [[String: Any]] {
		let data = try JSONSerialization.data(withJSONObject: c["experiment"]!)
		let exp = try JSONDecoder().decode(Experiment.self, from: data)
		#expect(variantFor(c["install"] as! String, exp)?.name == c["expect"] as? String, "\(c)")
	}
}

@Test func itSplitsAQueueIntoTheBatchesTheTSSDKSends() {
	for c in contract["batches"] as! [[String: Any]] {
		var queue: [(String, String, Int)] = []
		for run in c["queue"] as! [[Any]] {
			queue += Array(repeating: (run[0] as! String, run[1] as! String, run[3] as! Int), count: run[2] as! Int)
		}
		var sizes: [Int] = []
		while !queue.isEmpty {
			let n = leadingRun(queue, overhead: c["overhead"] as! Int)
			sizes.append(n)
			queue.removeFirst(n)
		}
		#expect(sizes == c["expect"] as! [Int], "\(c["queue"]!)")
	}
}

@Test func itTrimsTheSavedQueueAsTheTSSDKDoes() {
	let cases = contract["queueOverflow"] as! [[String: Any]]
	#expect(cases.count >= 5)
	for c in cases {
		let bytes = (c["queue"] as! [[Int]]).flatMap { Array(repeating: $0[1], count: $0[0]) }
		#expect(queueOverflow(bytes) == c["expect"] as! Int, "\(c["queue"]!)")
	}
}

// MARK: - A fake Maywind

/// One fake server per test, found by the host name the test gives its endpoint.
final class Fake: @unchecked Sendable {  // unchecked: its fields are only touched inside `lock`
	static let all = Locked<[String: Fake]>([:])
	let host = "t\(UUID().uuidString.prefix(8).lowercased()).test"
	private let lock = NSLock()
	private var _status = 204
	private var _config = #"{"v":0,"values":{},"experiments":[]}"#
	private var _posts: [[String: Any]] = []
	var offline = false

	init() { Fake.all.update { $0[host] = self } }

	var endpoint: URL { URL(string: "http://\(host)/")! }
	var status: Int {
		get { lock.withLock { _status } }
		set { lock.withLock { _status = newValue } }
	}
	var config: String {
		get { lock.withLock { _config } }
		set { lock.withLock { _config = newValue } }
	}
	var posts: [[String: Any]] { lock.withLock { _posts } }
	/// Each event sent: its type and name.
	var sent: [String] {
		posts.flatMap { ($0["events"] as! [[String: Any]]).map { "\($0["type"]!):\($0["name"] as? String ?? "")" } }
	}

	private var _queries: [String: [String]] = [:]
	/// The percent-encoded query of every request to `path`, in order.
	func queries(_ path: String) -> [String] { lock.withLock { _queries[path] ?? [] } }

	func answer(_ path: String, _ query: String, _ body: Data) -> (Int, Data) {
		lock.withLock {
			_queries[path, default: []].append(query)
			if path.hasPrefix(Contract.configPath) { return (200, Data(_config.utf8)) }
			guard let post = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else {
				Issue.record("the body sent to \(path) is not a JSON object: \(body.count) bytes")
				return (400, Data())
			}
			_posts.append(post)
			return (_status, _status == 204 ? Data() : Data(#"{"error":"bad key"}"#.utf8))
		}
	}

	func session() -> URLSession {
		let config = URLSessionConfiguration.ephemeral
		config.protocolClasses = [FakeProtocol.self]
		return URLSession(configuration: config)
	}
}

final class FakeProtocol: URLProtocol, @unchecked Sendable {
	override class func canInit(with request: URLRequest) -> Bool { true }
	override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
	override func stopLoading() {}

	override func startLoading() {
		let url = request.url!
		let fake = Fake.all.value[url.host ?? ""]!
		if fake.offline {
			client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
			return
		}
		var body = request.httpBody ?? Data()
		if let stream = request.httpBodyStream {
			stream.open()
			var buffer = [UInt8](repeating: 0, count: 65536)
			// Read to the end: hasBytesAvailable can be false before the first read on macOS, which left the body empty.
			while true {
				let n = stream.read(&buffer, maxLength: buffer.count)
				if n <= 0 { break }
				body.append(buffer, count: n)
			}
			stream.close()
		}
		let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedQuery ?? ""
		let (status, data) = fake.answer(url.path, query, body)
		let res = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: nil)!
		client?.urlProtocol(self, didReceive: res, cacheStoragePolicy: .notAllowed)
		client?.urlProtocol(self, didLoad: data)
		client?.urlProtocolDidFinishLoading(self)
	}
}

func tempDir() -> URL {
	FileManager.default.temporaryDirectory.appendingPathComponent("maywind-swift-\(UUID().uuidString)")
}

/// An SDK with no timer: the test sends when it wants to. Listeners run on `callbacks`.
func open(_ fake: Fake, _ dir: URL, callbacks: DispatchQueue = DispatchQueue(label: "test")) throws -> Core {
	try Core(
		key: "pk_test", version: "1.2.3", endpoint: fake.endpoint, directory: dir, session: fake.session(),
		callbacks: callbacks)
}

func kinds(_ core: Core) -> [String] { core.locked { $0.queue.map(\.e.type) } }
func queuedNs(_ core: Core) -> [Int64] { core.locked { $0.queue.map { $0.e.n! } } }

// MARK: - Behaviour

@Test func everyKindOfEventIsSentInOneBatchWithWhereItRan() throws {
	let fake = Fake()
	let dir = tempDir()
	let core = try open(fake, dir)
	core.push(Event("progress", name: "level-1", status: "complete", value: 120))
	core.push(Event("design", name: "shop:open"))
	core.send(wait: 5)
	#expect(fake.posts.count == 1)
	let b = fake.posts[0]
	#expect(b["key"] as? String == "pk_test")
	#expect(b["version"] as? String == "1.2.3")
	#expect(b["platform"] as? String == Contract.platform)
	#expect(b["runtime"] as? String == "app")
	#expect(b["sdk"] as? String == "swift/1.0.0")
	#expect(isSdkId(b["sdk"] as? String ?? ""))
	#expect((b["install"] as? String)?.count == 32)
	#expect(b["install"] as? String == Core.read(dir, Contract.installFile))
	#expect(fake.sent == ["session_start:", "progress:level-1", "design:shop:open"])
	let e = (b["events"] as! [[String: Any]])[1]
	#expect(e["s"] == nil && e["v"] == nil, "the queue's own fields stay home")
	#expect((e["ts"] as! NSNumber).int64Value > 1_700_000_000_000)
	#expect(kinds(core).isEmpty)
	#expect(Core.read(dir, Contract.queueFile) == "[]")
}

@Test func queriesAgreeWithTheContract() {
	#expect(contract["legacyBodyBytes"] as? Int == 65_536)
	let configCases = contract["configQuery"] as! [[String: String]]
	#expect(!configCases.isEmpty)
	for c in configCases {
		#expect(
			Contract.configQuery(
				key: c["key"]!, install: c["install"]!, platform: c["platform"]!, runtime: c["runtime"]!,
				version: c["version"]!) == c["expect"])
	}
	let eventCases = contract["eventQuery"] as! [[String: String]]
	#expect(!eventCases.isEmpty)
	for c in eventCases { #expect(Contract.eventQuery(key: c["key"]!) == c["expect"]) }
}

@Test func theConfigRequestSaysWhoIsAskingAndEventsCarryTheKeyInTheUrl() throws {
	let fake = Fake()
	let core = try open(fake, tempDir())
	core.loadConfig()
	#expect(
		fake.queries(Contract.configPath) == [
			Contract.configQuery(
				key: "pk_test", install: core.install, platform: Contract.platform, runtime: Contract.runtime,
				version: "1.2.3")
		])
	core.push(Event("design", name: "x"))
	core.send(wait: 5)
	#expect(fake.queries(Contract.eventsPath) == ["k=pk_test"])
}

@Test func nStartsAtZeroInASessionGrowsByOneAndQueuedEventsKeepTheirsAcrossARestart() throws {
	let fake = Fake()
	fake.status = 503
	let dir = tempDir()
	let core = try open(fake, dir)
	core.push(Event("design", name: "a"))
	core.push(Event("design", name: "b"))
	#expect(queuedNs(core) == [0, 1, 2])
	core.send(wait: 5)
	core.save()
	#expect(!FileManager.default.fileExists(atPath: dir.appendingPathComponent("mw_n").path), "no counter is kept")
	let again = try open(fake, dir)  // a restart: the queue is kept, the session is new and counts from 0
	again.push(Event("design", name: "c"))
	#expect(queuedNs(again) == [0, 1, 2, 0, 1])
	again.send(wait: 5)
	let sent = fake.posts.flatMap { $0["events"] as! [[String: Any]] }.map { ($0["n"] as! NSNumber).int64Value }
	#expect(Array(sent.prefix(3)) == [0, 1, 2], "a resent batch carries the same numbers")
}

@Test func anEventTheServerWouldRefuseIsDroppedBeforeItIsQueued() throws {
	let core = try open(Fake(), tempDir())
	core.push(Event("resource", name: "coins", status: "source", value: 0))
	core.push(Event("design", name: "bad name!"))
	core.push(Event("design", name: "x", value: .nan))
	#expect(kinds(core) == ["session_start"])
}

@Test func offlineOrBusyKeepsTheQueueForTheNextLaunchAndARefusalDropsIt() throws {
	let fake = Fake()
	let dir = tempDir()
	fake.status = 503
	let core = try open(fake, dir)
	core.push(Event("design", name: "kept"))
	core.send(wait: 5)
	core.save()
	#expect(kinds(core).count == 2, "kept after a 503")

	fake.status = 204
	let again = try open(fake, dir)  // the next launch
	#expect(kinds(again) == ["session_start", "design", "session_start"])
	again.send(wait: 5)
	#expect(fake.posts.count == 1 + 2, "one refused try, then one batch per session")

	fake.status = 400
	again.push(Event("design", name: "refused"))
	again.send(wait: 5)
	#expect(kinds(again).isEmpty, "a 4xx is final")
	#expect(again.locked { $0.warned })

	fake.offline = true
	again.push(Event("design", name: "offline"))
	again.send(wait: 5)
	#expect(kinds(again) == ["design"], "offline: kept")
}

@Test func theTimerWaitsLongerAfterEachFailedSendAsTheTSSDKDoes() throws {
	let cases = contract["retryTicks"] as! [[String: Any]]
	#expect(cases.count >= 10)
	for c in cases {
		let got = retryTicks(c["failures"] as! Int, every: (c["intervalMs"] as! Double) / 1000)
		#expect(got == c["expect"] as? Int, "\(c)")
	}
	let fake = Fake()
	fake.status = 503
	let core = try open(fake, tempDir())
	core.send(wait: 5)
	// The timer's ticks at which it sends, of the next `n`.
	let tried = { (n: Int) in
		(1...n).filter { _ in
			let due = core.tick(every: 10)
			if due { core.send(wait: 5) }
			return due
		}
	}
	#expect(tried(90) == [2, 6, 14, 30, 60, 90], "at most 5 minutes apart")
	#expect(fake.posts.count == 7)
	fake.status = 204
	core.send(wait: 5)  // asked to send now, it does
	#expect(kinds(core).isEmpty)
	#expect(tried(3) == [1, 2, 3], "a send that works ends the waiting")
}

@Test func theQueueKeepsTheNewest500AndSends100AtATime() throws {
	let fake = Fake()
	let core = try open(fake, tempDir())
	for i in 0..<(Contract.maxQueue + 10) { core.push(Event("design", name: "e\(i)")) }
	#expect(core.locked { $0.queue.count } == Contract.maxQueue)
	#expect(core.locked { $0.queue[0].e.name } == "e10", "the oldest went first")
	core.send(wait: 5)
	#expect(fake.posts.map { ($0["events"] as! [Any]).count } == [100, 100, 100, 100, 100])
}

@Test func aHeavyQueueGoesInBatchesWithinTheByteBudget() throws {
	let fake = Fake()
	let core = try open(fake, tempDir())
	for i in 0..<100 { core.push(Event("error", name: "boom \(i)", detail: String(repeating: "d", count: 4000))) }
	core.send(wait: 5)
	#expect(fake.posts.count > 2)
	for body in fake.posts {
		#expect(try JSONSerialization.data(withJSONObject: body).count <= Contract.maxBatchBytes)
	}
	#expect(fake.posts.map { ($0["events"] as! [Any]).count }.reduce(0, +) == 101)
	#expect(core.locked { $0.queue.isEmpty })
}

@Test func theSavedQueueKeepsTheNewestEventsWithinTheByteBudget() throws {
	let core = try open(Fake(), tempDir())
	for i in 0..<300 { core.push(Event("error", name: "boom \(i)", detail: String(repeating: "d", count: 4000))) }
	core.save()
	let text = Core.read(core.dir, Contract.queueFile)!
	#expect(text.utf8.count <= Contract.maxQueueBytes)
	let kept = core.locked { $0.queue.count }
	#expect(kept < 300 && kept > 200)
	#expect(core.locked { $0.queue.last?.e.name } == "boom 299", "the newest stay")
}

@Test func optingOutStopsEverythingAndIsRemembered() throws {
	let fake = Fake()
	let dir = tempDir()
	let core = try open(fake, dir)
	core.optOut(true)
	core.push(Event("design", name: "ignored"))
	core.send(wait: 5)
	#expect(fake.posts.isEmpty)
	#expect(!FileManager.default.fileExists(atPath: dir.appendingPathComponent(Contract.queueFile).path))
	let again = try open(fake, dir)
	#expect(again.locked { $0.optedOut })
	#expect(kinds(again).isEmpty, "no session for a player who opted out")
	again.optOut(false)
	#expect(kinds(again) == ["session_start"])
}

@Test func aPlayerWhoOptedOutCausesNoRequestAtStartAndOptingBackInDownloadsTheConfig() async throws {
	let fake = Fake()
	let dir = tempDir()
	try open(fake, dir).optOut(true)
	Core.write(dir, Contract.configFile, #"{"v":1,"values":{"speed":2},"experiments":[]}"#)
	let core = try open(fake, dir)
	core.run(every: 3600)
	await core.ready()  // without a download
	core.push(Event("design", name: "ignored"))
	core.hidden()
	core.sendNow(within: 5)
	#expect(fake.queries(Contract.configPath).isEmpty && fake.posts.isEmpty, "no request at all")
	#expect(core.config("speed", as: Int.self) == 2, "the cached config applies")

	core.optOut(false)
	core.queue.sync {}
	#expect(fake.queries(Contract.configPath).count == 1, "the download the start skipped")
	#expect(core.config("speed", as: Int.self) == nil, "the fresh config: it has no values")
	#expect(fake.sent == ["session_start:"])
	core.optOut(true)
	core.optOut(false)
	core.queue.sync {}
	#expect(fake.queries(Contract.configPath).count == 1, "downloaded once a launch")
}

@Test func optingOutHoldsWhenItCannotBeWrittenDown() throws {
	let fake = Fake()
	let dir = tempDir()
	let core = try open(fake, dir)
	core.save()
	// A folder in its place, with something in it: the write fails.
	try FileManager.default.createDirectory(
		at: dir.appendingPathComponent(Contract.optOutFile).appendingPathComponent("x"), withIntermediateDirectories: true)
	core.optOut(true)
	#expect(Core.read(dir, Contract.optOutFile) == nil)
	core.push(Event("design", name: "ignored"))
	core.loadConfig()
	core.send(wait: 5)
	#expect(core.locked { $0.optedOut })
	#expect(fake.queries(Contract.configPath).isEmpty && fake.posts.isEmpty, "no request at all")
}

@Test func aDamagedEventInTheSavedQueueDoesNotStopTheGame() throws {
	let fake = Fake()
	for damaged in ["[null]", #"[1,"x",[],{}]"#, "{broken"] {
		let dir = tempDir()
		Core.write(dir, Contract.queueFile, damaged)
		#expect(kinds(try open(fake, dir)) == ["session_start"], "\(damaged)")
	}
}

@Test func aBuildWithANewKeyTakesOverWhatTheGameSavedUnderItsOldOnes() throws {
	let base = tempDir()
	let fm = FileManager.default
	func folder(_ key: String, _ previous: [String] = []) -> URL {
		Core.ownFolder(base: base, key: key, previousKeys: previous)
	}
	let nowhere = URL(string: "http://127.0.0.1:9")!
	let old = folder("pk_old")
	#expect(old.path == base.appendingPathComponent("maywind/pk_old").path)
	let before = try Core(key: "pk_old", version: "1", endpoint: nowhere, directory: old)
	before.optOut(true)

	// "" and a key without a usable character name no folder of their own: they must not move the others'.
	let new = folder("pk_new", ["", "/", "pk_never_played", "pk_old"])
	#expect(new.path == base.appendingPathComponent("maywind/pk_new").path)
	let after = try Core(key: "pk_new", version: "1", endpoint: nowhere, directory: new)
	#expect(after.install == before.install)
	#expect(after.locked { $0.optedOut }, "still opted out")
	#expect(!fm.fileExists(atPath: old.path), "moved, not copied")

	// What the new key already has wins.
	try fm.createDirectory(at: old, withIntermediateDirectories: true)
	#expect(folder("pk_new", ["pk_old"]).path == new.path)
	#expect(fm.fileExists(atPath: old.path))
	// Too long for a folder name, so it can't be moved: it is used where it is.
	#expect(folder(String(repeating: "k", count: 300), ["pk_old"]).path == old.path)
}

@Test func remoteConfigValuesVariantsAndListeners() async throws {
	let fake = Fake()
	let dir = tempDir()
	fake.config = #"""
		{"v":3,"values":{"speed":2.5,"title":"Hi","on":true},"experiments":[{"id":"level6","variants":[
		{"name":"control","weight":0,"values":{}},{"name":"easier","weight":1,"values":{"speed":1.5}}]}]}
		"""#
	let callbacks = DispatchQueue(label: "test")
	let core = try open(fake, dir, callbacks: callbacks)
	let calls = Locked(0)
	_ = core.addListener { calls.update { $0 += 1 } }
	core.loadConfig()
	await core.ready()
	callbacks.sync {}
	#expect(calls.value == 1)
	#expect(core.config("speed", as: Double.self) == 1.5, "the variant's values win")
	#expect(core.config("title", as: String.self) == "Hi")
	#expect(core.config("speed", as: Int.self) == nil, "1.5 is not an Int")
	#expect(core.config("on", as: Bool.self) == true)
	#expect(core.config("title", as: Bool.self) == nil)
	#expect(core.locked { $0.assigned["level6"] } == "easier")

	// The variant is reported once, and again only when it changes.
	core.send(wait: 5)
	core.push(Event("design", name: "later"))
	core.send(wait: 5)
	#expect((fake.posts[0]["ab"] as? [String: String]) == ["level6": "easier"])
	#expect(fake.posts[1]["ab"] == nil)

	// Offline at the next launch: the cached copy.
	fake.config = "not json"
	let again = try open(fake, dir)
	again.loadConfig()
	#expect(again.config("speed", as: Double.self) == 1.5)
}

@Test func goingToTheBackgroundEndsTheSessionWithItsFrameRateAndALongBreakStartsANewOne() throws {
	let fake = Fake()
	let core = try open(fake, tempDir())
	for i in 0...90 {
		// 60 frames of 16 ms and 30 of 100 ms
		core.frame(at: Double(i <= 60 ? i * 16 : 960 + (i - 60) * 100) / 1000)
	}
	core.hidden()
	core.hidden()  // twice is once
	let e = core.locked { $0.queue.map { ($0.e.type, $0.e.name, $0.e.value) } }
	#expect(e.count == 4)
	#expect(e[1].0 == "perf" && e[1].1 == "fps" && e[1].2 == 22.727, "90 frames in 3960 ms")
	#expect(e[2].1 == "slow_frames" && e[2].2 == 33.333)
	#expect(e[3].0 == "session_end")
	let session = core.locked { $0.session }
	core.shown()
	core.queue.sync {}
	#expect(core.locked { $0.session } == session, "back within 5 minutes: the same session")
	#expect(fake.queries(Contract.configPath).isEmpty)
	core.hidden()
	fake.config = #"{"v":1,"values":{"speed":2},"experiments":[]}"#
	core.locked { $0.pausedAt = nowMs() - Contract.newSessionAfterMs - 1 }
	core.shown()
	#expect(core.locked { $0.session } != session)
	core.queue.sync {}
	#expect(fake.sent.last == "session_start:")
	#expect(core.config("speed", as: Int.self) == 2, "and the config is downloaded again")
	#expect(fake.queries(Contract.configPath).count == 1)
}

@Test func quittingSendsWhatIsQueued() throws {
	let fake = Fake()
	let core = try open(fake, tempDir())
	core.push(Event("design", name: "last"))
	core.hidden()
	core.sendNow(within: 2)
	#expect(fake.sent == ["session_start:", "design:last", "session_end:"])
}

@Test func startNeedsAKeyAndAVersion() {
	#expect(throws: Maywind.StartError.self) {
		try Core(key: "", version: "1", endpoint: URL(string: "http://127.0.0.1:9")!, directory: tempDir())
	}
}

@Test func eventFieldsSurviveStorageAndSendingAndInvalidFieldsAreDropped() throws {
	let fake = Fake()
	let dir = tempDir()
	let core = try open(fake, dir)
	let fields: [String: MaywindField] = [
		"hero": .string("ma\u{0}ge" + String(repeating: "x", count: 200)),
		"lvl": .number(3), "boss": .bool(true), "flag": .bool(false),
	]
	core.push(Event("design", name: "pick", fields: fields))
	core.push(Event("design", name: "empty", fields: [:]))
	core.push(Event("design", name: "legacy"))
	let limit = contract["maxFields"] as! Int
	let atLimit = Dictionary(
		uniqueKeysWithValues: (0..<limit).map { ("k\($0)", MaywindField.number(Double($0))) })
	core.push(Event("design", name: "boundary", fields: atLimit))
	var tooMany = atLimit
	tooMany["extra"] = .bool(true)
	core.push(Event("design", name: "refused", fields: tooMany))
	for key in ["", "bad key", String(repeating: "x", count: 65), "é"] {
		core.push(Event("design", name: "refused", fields: [key: .number(1)]))
	}
	for n in [Double.nan, .infinity, -.infinity] {
		let e = Event("design", name: "refused", fields: ["n": .number(n)])
		#expect(problem(e) == "bad field value")
		core.push(e)
	}
	#expect(kinds(core) == ["session_start", "design", "design", "design", "design"])
	core.save()
	let again = try open(fake, dir)
	let textLimit = contract["maxFieldText"] as! Int
	var expected = fields
	expected["hero"] = .string(String(("ma ge" + String(repeating: "x", count: 200)).prefix(textLimit)))
	#expect(core.locked { $0.queue[1].e.fields } == expected)
	#expect(again.locked { $0.queue[1].e.fields } == expected)
	#expect(core.locked { $0.queue[2].e.fields } == nil)
	again.send(wait: 5)
	let events = fake.posts[0]["events"] as! [[String: Any]]
	let sent = events[1]["fields"] as! [String: Any]
	#expect(sent["hero"] as? String == String(("ma ge" + String(repeating: "x", count: 200)).prefix(textLimit)))
	#expect(sent["lvl"] as? Double == 3)
	#expect(sent["boss"] as? Bool == true && sent["flag"] as? Bool == false)
	#expect(events[2]["fields"] == nil)
	#expect(events[3]["fields"] == nil)
	#expect((events[4]["fields"] as? [String: Any])?.count == limit)
}

@Test func fieldTextIsCleanedBeforeCuttingAndBoundedByScalars() throws {
	let core = try open(Fake(), tempDir())
	let text = "a" + String(repeating: "\u{301}", count: 1000)
	core.push(Event("design", name: "pick", fields: [
		"text": .string(text),
		"controls": .string(String(repeating: "\u{1}", count: 150) + "abc"),
		"ranges": .string("\u{0}\u{1f}\u{7f}\u{9f}\u{2028}\u{2029}abc"),
	]))
	let fields = core.locked { $0.queue[1].e.fields! }
	#expect(fields["controls"] == .string(" abc"))
	#expect(fields["ranges"] == .string(" abc"))
	if case .string(let value) = fields["text"] {
		#expect(value.unicodeScalars.count == Contract.maxFieldText)
		#expect(value == String(String.UnicodeScalarView(text.unicodeScalars.prefix(Contract.maxFieldText))))
	} else {
		Issue.record("missing field text")
	}
}

@Test func detailKeepsStackLinesAndCutsUnicodeScalars() throws {
	for c in contract["cleanDetail"] as! [[String: String]] {
		#expect(cleanDetail(c["input"]!) == c["expect"]!)
	}
	let text = "😀" + String(repeating: "a\u{301}", count: 3000)
	#expect(cleanDetail(text).unicodeScalars.count == Contract.maxDetail)
	let fake = Fake()
	let core = try open(fake, tempDir())
	core.push(Event("error", name: "crash", detail: "one\r\n\tstack\u{1}\u{2}"))
	core.push(Event("error", name: "empty", detail: ""))
	core.push(Event("error", name: "absent"))
	core.save()
	let data = Data(Core.read(core.dir, Contract.queueFile)!.utf8)
	let saved = try JSONSerialization.jsonObject(with: data) as! [[String: Any]]
	#expect(saved[1]["detail"] as? String == "one\n\tstack  ")
	#expect(saved[2]["detail"] == nil && saved[3]["detail"] == nil)
	let again = try open(fake, core.dir)
	again.send(wait: 5)
	let wire = fake.posts[0]["events"] as! [[String: Any]]
	#expect(wire[1]["detail"] as? String == "one\n\tstack  ", "detail survives restart and sending")
	#expect(wire[2]["detail"] == nil && wire[3]["detail"] == nil)
}

@Test func exceptionCaptureSkipsBusyLocks() throws {
	let shared = Locked(7)
	shared.update { _ in
		#expect(shared.tryUpdate { $0 } == nil)
	}
	#expect(shared.tryUpdate { $0 } == 7)
	let core = try open(Fake(), tempDir())
	let crash = Event("error", name: "crash", status: "critical", detail: "at boss()")
	core.locked { state in
		let before = state.queue.count
		#expect(!core.capture(crash))
		#expect(state.queue.count == before)
	}
	#expect(core.capture(crash))
	#expect(core.locked { $0.queue.last?.e.name } == "crash")
}

@Test func errorMessagesShareDetailPrivacyRules() throws {
	for c in contract["cleanMessage"] as! [[String: String]] {
		#expect(cleanMessage(c["input"]!) == c["expect"]!)
	}
	let core = try open(Fake(), tempDir())
	for c in contract["cleanDetail"] as! [[String: String]] where !c["input"]!.contains("\n") && c["input"]!.count < 300 {
		core.push(Event("error", name: c["input"]!))
		let expected = c["expect"]!.replacingOccurrences(of: #"[\u0000-\u001f\u007f-\u009f\u2028\u2029]+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
		if !expected.isEmpty { #expect(core.locked { $0.queue.last?.e.name } == expected) }
	}
}

@Test func exceptionCaptureDoesNothingAfterOptOut() throws {
	let core = try open(Fake(), tempDir())
	core.save()
	core.optOut(true)
	let crash = Event("error", name: "crash", status: "critical", detail: "at boss()")
	#expect(!core.capture(crash))
	#expect(core.locked { $0.queue.isEmpty })
	#expect(Core.read(core.dir, Contract.queueFile) == nil)
	let again = try open(Fake(), core.dir)
	#expect(!again.capture(crash))
	#expect(Core.read(core.dir, Contract.queueFile) == nil)
}

@Test func anEndpointsTrailingSlashesAreDroppedBeforeThePath() {
	// As sdk/maywind.ts does. Foundation on macOS 15 kept "//v1/c" from appendingPathComponent.
	for endpoint in ["http://h", "http://h/", "http://h//"] {
		#expect(endpointURL(URL(string: endpoint)!, Contract.configPath).absoluteString == "http://h/v1/c", "\(endpoint)")
	}
	#expect(endpointURL(URL(string: "https://h/maywind/")!, Contract.eventsPath).absoluteString == "https://h/maywind/v1/e")
}

@Test func errorRedactionCutsInputBeforeScanning() throws {
	#expect(cleanMessage("https://game.test/?" + String(repeating: "a", count: 600) + " tail") == "Message too long to keep")
	#expect(cleanDetail("https://game.test/?" + String(repeating: "a", count: 8000) + " tail") == "")
	let letters = String(repeating: "a", count: 4_000_000)
	#expect(cleanDetail(letters) == "")
	#expect(cleanMessage(letters) == "Message too long to keep")
	let best = fastest {
		_ = cleanDetail(letters)
		_ = cleanMessage(letters)
	}
	#expect(best < .milliseconds(50), "\(best)")
}

/// The fastest of five runs, so pauses on a busy machine (tests run in parallel) don't count, while work that is slow
/// every time, such as a scan of the whole input, still does.
func fastest(_ body: () -> Void) -> Duration {
	(0..<5).map { _ in ContinuousClock().measure(body) }.min()!
}

@Test func cleaningATypicalStackTakesAFewMilliseconds() {
	let line = "    at fn (https://game.example/assets/index-abc123.js?v=1#x:12:34) /Users/ana/game.ts\n"
	let stack = String(String(repeating: line, count: 50).prefix(4000))
	#expect(cleanDetail(stack).contains("~/game.ts"))
	// About 1-2 ms in a release build; generous for a debug one.
	let best = fastest { _ = cleanDetail(stack) }
	#expect(best < .milliseconds(20), "\(best)")
}

@Test func urlRedactionScansLongUrlsWithoutQueryOrFragmentLinearly() {
	let url = "https://game.test/" + String(repeating: "a", count: 7900)
	// Stay below the input bound so dropping a partial token cannot mask URL scanning cost.
	#expect(cleanDetail(url) == String(url.prefix(Contract.maxDetail)))
	let best = fastest { _ = cleanDetail(url) }
	#expect(best < .milliseconds(50), "\(best)")
}


// MARK: - Time to playable and memory

func perf(_ core: Core, _ name: String) -> [Double] {
	core.locked { $0.queue.filter { $0.e.type == "perf" && $0.e.name == name }.compactMap(\.e.value) }
}

@Test func thePerfNamesAreTheContracts() {
	let perf = contract["perf"] as! [String: String]
	#expect(perf["boot"] == Contract.perfBoot)
	#expect(perf["memory"] == Contract.perfMemory)
}

@Test func playableSendsBootOncePerSession() throws {
	let core = try open(Fake(), tempDir())
	let start = core.locked { $0.bootStart }
	core.playable(at: start + 2.345678)
	core.playable(at: start + 9)  // the second call in a session does nothing
	#expect(perf(core, "boot") == [2345.678])
	#expect(core.locked { $0.queue.allSatisfy { problem($0.e) == nil } })
}

@Test func aNewSessionMeasuresBootFromItsOwnStart() throws {
	let core = try open(Fake(), tempDir())
	core.locked { $0.bootStart = uptime() - 5 }
	core.playable()
	let first = try #require(perf(core, "boot").first)
	#expect(first >= 5000, "the first session started five seconds ago")

	core.hidden()
	core.locked { $0.pausedAt = nowMs() - Contract.newSessionAfterMs - 1 }
	core.shown()  // a new session starts here, with a new start
	core.playable()
	let second = try #require(perf(core, "boot").last)
	#expect(perf(core, "boot").count == 2)
	#expect(second < first, "measured from the resume, not the first start")
	#expect(second < 5000)
}

@Test func memorySendsMemoryMbRoundedToOneDecimal() throws {
	let core = try open(Fake(), tempDir())
	core.push(memoryEvent(412.349))
	core.push(memoryEvent(.nan))  // refused by problem(), not queued
	#expect(perf(core, "memory_mb") == [412.3])
}

@Test func memoryIsSampledEvery60SecondsWhileInFront() throws {
	let core = try open(Fake(), tempDir())
	let start = 1000.0  // a whole number: with the clock's own fraction, start + 60 - start can be just under 60
	core.locked { $0.bootStart = start }
	core.sampleMemory(at: start + 59) { 100 }
	#expect(perf(core, "memory_mb").isEmpty, "not yet")
	core.sampleMemory(at: start + 60) { 100.04 }
	core.sampleMemory(at: start + 119) { 200 }
	#expect(perf(core, "memory_mb") == [100])
	core.sampleMemory(at: start + 120) { nil }  // unreadable: nothing is sent
	core.hidden()
	core.sampleMemory(at: start + 300) { 300 }
	#expect(perf(core, "memory_mb") == [100], "paused: no sample")
	core.shown()
	core.sampleMemory(at: start + 300) { 300 }
	#expect(perf(core, "memory_mb") == [100, 300])
}

@Test func residentMemoryIsReadOnApplePlatformsOnly() {
	#if canImport(Darwin)
		#expect((residentMB() ?? 0) > 0)
	#else
		#expect(residentMB() == nil)
	#endif
}

@Test func automaticMemorySamplingCanBeTurnedOff() throws {
	let off = try Core(
		key: "pk_test", version: "1", endpoint: URL(string: "http://127.0.0.1:9")!, directory: tempDir(), memory: false)
	let start = off.locked { $0.bootStart }
	off.tickMemory(at: start + 600) { 100 }
	#expect(perf(off, "memory_mb").isEmpty, "off: nothing is queued")

	let on = try open(Fake(), tempDir())
	let onStart = on.locked { $0.bootStart }
	on.tickMemory(at: onStart + 600) { 100 }
	#expect(perf(on, "memory_mb") == [100], "on by default")
}
