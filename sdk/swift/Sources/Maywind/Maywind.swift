// Maywind for Swift: game analytics, remote config and A/B tests, for a Maywind server you run yourself.
//
// A port of the TypeScript SDK (sdk/maywind.ts), which is the reference: the same calls, events, queue, sessions and
// variant pick. The tests check it against sdk/contract.json, which is written from the TS SDK.
//
//   try Maywind.start(key: "pk_...", version: "1.0.0", endpoint: URL(string: "https://your-maywind.example")!)
//
//   Maywind.progress("level-3", .complete, value: 980)
//   Maywind.design("shop:open")
//   Maywind.purchase("coin_pack", amount: 1.99, currency: "USD")
//   Maywind.earn("coins", 50, from: "level_reward")
//   Maywind.spend("coins", 200, on: "powerup")
//   Maywind.ad("level_end", .show, network: "admob", revenue: 0.01)
//   Maywind.error("Boss fight crashed", severity: .critical)
//
//   await Maywind.ready()                                          // the first config download, or its failure
//   let speed = Maywind.config("level6_wind_speed", default: 1.0)  // the default if missing or another type
//   Maywind.onConfig { applySettings() }                           // on the main queue
//   Maywind.variant("level6_difficulty")                           // nil when not running
//   Maywind.playable()                                             // the game can be played: sends the time since start, once per session
//   Maywind.memory(412.5)                                          // resident memory in MB (also sampled every 60 seconds)
//   Maywind.optOut(true)
//
// The platform (ios, macos, tvos, visionos) and the runtime (app) are detected; an iPad game on a Mac is macos. The
// app's lifecycle ends sessions and sends events by itself, and on iOS, tvOS and visionOS a CADisplayLink measures
// frame rate (`performance: false` turns that off).

import Foundation

#if canImport(FoundationNetworking)
	import FoundationNetworking
#endif
#if canImport(UIKit)
	import UIKit
#elseif canImport(AppKit)
	import AppKit
#endif

// MARK: - The public API

/// One named value attached to an event. Encoded as a JSON primitive.
public enum MaywindField: Codable, Equatable, Sendable {
	case string(String)
	case number(Double)
	case bool(Bool)

	public init(from decoder: any Decoder) throws {
		let c = try decoder.singleValueContainer()
		if let b = try? c.decode(Bool.self) {
			self = .bool(b)
		} else if let n = try? c.decode(Double.self) {
			self = .number(n)
		} else {
			self = .string(try c.decode(String.self))
		}
	}

	public func encode(to encoder: any Encoder) throws {
		var c = encoder.singleValueContainer()
		switch self {
		case .string(let s): try c.encode(s)
		case .number(let n): try c.encode(n)
		case .bool(let b): try c.encode(b)
		}
	}
}

public enum Maywind {
	/// Where the player is in a stage or level.
	public enum Progress: String, Sendable { case start, complete, fail }
	/// What happened with an ad.
	public enum AdAction: String, Sendable { case show, click, reward, fail }
	/// How bad an error is.
	public enum Severity: String, Sendable { case info, warning, error, critical }

	/// Why `start` could not start.
	public enum StartError: Error {
		case missingKeyOrVersion
		case dataDirectory(any Error)
	}

	/// A function `onConfig` runs. Call `stop` to stop it running.
	public struct ConfigListener: Sendable {
		let id: Int
		public func stop() { shared.value?.removeListener(id) }
	}

	static let shared = Locked<Core?>(nil)

	/// Starts the SDK: a session, the remote config download, and sending every 10 seconds. Runs once; later calls do
	/// nothing. `dataDirectory` is where the queue, the install id and the cached config are kept (default:
	/// Application Support/maywind/<key>). `previousKeys` is for a build with a new key: the game's earlier keys, newest
	/// first. The first of their folders found becomes the new key's, unless it has its own already, so players keep
	/// their install id and opt-out. Not used with `dataDirectory`.
	public static func start(
		key: String,
		version: String,
		endpoint: URL,
		performance: Bool = true,
		dataDirectory: URL? = nil,
		memory: Bool = true,
		previousKeys: [String] = []
	) throws {
		try shared.update { current in
			guard current == nil else { return }
			let core = try Core(
				key: key, version: version, endpoint: endpoint, directory: dataDirectory, memory: memory,
				previousKeys: previousKeys)
			core.run()
			Lifecycle.watch(core, performance: performance)
			current = core
		}
	}

	/// Returns once the first remote config download has finished or failed. Never throws.
	public static func ready() async {
		await shared.value?.ready()
	}

	/// A remote config value, or `fallback` when the key isn't set, nothing has been downloaded yet, or the value is
	/// not a `T`.
	public static func config<T: Decodable>(_ key: String, default fallback: T) -> T {
		shared.value?.config(key, as: T.self) ?? fallback
	}

	/// Runs `f` on the main queue whenever config values arrive or change.
	@discardableResult
	public static func onConfig(_ f: @escaping @Sendable () -> Void) -> ConfigListener {
		ConfigListener(id: shared.value?.addListener(f) ?? 0)
	}

	/// The A/B variant this install is in, or nil when the experiment isn't running.
	public static func variant(_ experiment: String) -> String? {
		shared.value?.locked { $0.assigned[experiment] }
	}

	/// Sends queued events now. Failed sends stay queued and are retried later.
	public static func flush() async {
		await shared.value?.flush()
	}

	/// Call when the game can be played (menu shown, first level loaded): sends the seconds since `start` as
	/// milliseconds, once per session. After a new session starts, the next call measures from that session's start.
	public static func playable() {
		shared.value?.playable()
	}

	/// Reports resident memory in megabytes (one decimal) from the game's own measurement. The SDK also samples it
	/// itself every 60 seconds while the game is in front (`start(memory: false)` turns that off).
	public static func memory(_ mb: Double) {
		push(memoryEvent(mb))
	}

	/// Progress through a stage or level. `value` is optional: a score, or seconds taken.
	public static func progress(
		_ stage: String, _ status: Progress, value: Double? = nil, fields: [String: MaywindField]? = nil
	) {
		push(Event("progress", name: stage, status: status.rawValue, value: value, fields: fields))
	}

	/// A custom event, such as `design("shop:open")` or `design("boss:damage", value: 120)`. Names: letters, digits and
	/// `_ . : / -`, up to 64 characters.
	public static func design(
		_ name: String, value: Double? = nil, fields: [String: MaywindField]? = nil
	) {
		push(Event("design", name: name, value: value, fields: fields))
	}

	/// A real-money purchase. `amount` is in whole currency units (1.99), `currency` an ISO code ("USD"). `place` is
	/// optional: "shop", "level_fail".
	public static func purchase(
		_ item: String, amount: Double, currency: String, place: String? = nil,
		fields: [String: MaywindField]? = nil
	) {
		push(
			Event(
				"business", name: item, value: amount, item: place, currency: currency.uppercased(),
				fields: fields))
	}

	/// In-game currency given to the player, such as `earn("coins", 50, from: "level_reward")`.
	public static func earn(
		_ currency: String, _ amount: Double, from: String? = nil, fields: [String: MaywindField]? = nil
	) {
		push(
			Event("resource", name: currency, status: "source", value: amount, item: from, fields: fields)
		)
	}

	/// In-game currency the player spent, such as `spend("coins", 200, on: "powerup")`.
	public static func spend(
		_ currency: String, _ amount: Double, on: String? = nil, fields: [String: MaywindField]? = nil
	) {
		push(Event("resource", name: currency, status: "sink", value: amount, item: on, fields: fields))
	}

	/// An ad event. `revenue` is optional, in your main currency, if the ad network reports it.
	public static func ad(
		_ placement: String, _ action: AdAction, network: String? = nil, revenue: Double? = nil,
		fields: [String: MaywindField]? = nil
	) {
		push(
			Event(
				"ad", name: placement, status: action.rawValue, value: revenue, item: network,
				fields: fields))
	}

	/// An error, cut to 300 characters. It is written to disk at once, so a crash right after doesn't lose it.
	public static func error(
		_ message: String, severity: Severity = .error, fields: [String: MaywindField]? = nil, detail: String? = nil
	) {
		guard let core = shared.value else { return }
		core.push(
			Event(
				"error", name: message, status: severity.rawValue,
				fields: fields, detail: detail))
		core.save()
	}

	#if canImport(ObjectiveC)
		/// Reports uncaught Foundation exceptions. Does not catch Swift errors, traps or signals.
		public static func captureExceptions() {
			ExceptionCapture.install()
		}
	#endif

	/// `true`: stop sending and drop queued events, remembered across launches. `false`: start again.
	public static func optOut(_ off: Bool = true) {
		shared.value?.optOut(off)
	}

	/// Whether the player has opted out.
	public static func isOptedOut() -> Bool {
		shared.value?.locked { $0.optedOut } ?? false
	}

	/// This install's id, sent with every batch: show it where a player can copy it, so they can ask you to erase what
	/// this install sent (the game's Setup page in the admin erases an install by it). nil before `start`; the same
	/// while opted out.
	public static func installId() -> String? {
		shared.value?.install
	}

	static func push(_ e: Event) {
		shared.value?.push(e)
	}
}

#if canImport(ObjectiveC)
	/// The process handler is installed once; keep the handler it replaces.
	enum ExceptionCapture {
		static let installed = Locked(false)
		static let previous = Locked<NSUncaughtExceptionHandler?>(nil)

		static func install() {
			installed.update { installed in
				guard !installed else { return }
				previous.update { $0 = NSGetUncaughtExceptionHandler() }
				NSSetUncaughtExceptionHandler { exception in
					ExceptionCapture.report(exception)
					let previous = ExceptionCapture.previous.tryUpdate { $0 } ?? nil
					previous?(exception)
				}
				installed = true
			}
		}

		static func report(_ exception: NSException) {
			let message = [exception.name.rawValue, exception.reason].compactMap { $0 }.joined(separator: ": ")
			guard let core = Maywind.shared.tryUpdate({ $0 }) ?? nil else { return }
			guard core.capture(Event("error", name: message, status: "critical", detail: exception.callStackSymbols.joined(separator: "\n"))) else { return }
			core.sendNow(within: 2)
		}
	}
#endif

// MARK: - The contract (sdk/wire.ts). The tests check every value here against sdk/contract.json.

public enum Contract {
	static let eventsPath = "/v1/e"
	static let configPath = "/v1/c"
	static let runtime = "app"
	/// A query value: every byte but `A-Z a-z 0-9 - _ . ~` as `%XX`, the same bytes the TS SDK's cases give.
	static func encode(_ s: String) -> String {
		s.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~")) ?? ""
	}
	/// The query of a config request: the key and who is asking (`configQuery` in the contract).
	static func configQuery(key: String, install: String, platform: String, runtime: String, version: String) -> String {
		"k=\(encode(key))&i=\(encode(install))&p=\(encode(platform))&r=\(encode(runtime))&v=\(encode(version))"
	}
	/// The query of an event post: the key, so the server rate-limits before it reads the body (`eventQuery`).
	static func eventQuery(key: String) -> String { "k=\(encode(key))" }
	/// This package's own version; the README states it, and a test checks the two agree.
	static let sdkVersion = "1.0.0"
	/// What each batch's `sdk` says (SDK_ID in sdk/wire.ts).
	static let sdkId = "swift/" + sdkVersion
	static let maxEvents = 100
	static let maxQueue = 500
	/// The most bytes of encoded JSON one batch may take (a browser's keepalive limit; every SDK keeps to it).
	static let maxBatchBytes = 60_000
	/// The most bytes of encoded JSON the saved queue may take, as well as `maxQueue` events.
	static let maxQueueBytes = 1_000_000
	static let maxMessage = 300
	static let maxDetail = 4000
	static let maxFields = 16
	static let maxFieldText = 100
	static let flushInterval: TimeInterval = 10
	/// The longest the timer waits before it tries to send again, in seconds.
	static let retryMax: TimeInterval = 5 * 60
	static let newSessionAfterMs: Int64 = 5 * 60 * 1000
	static let eventTypes = [
		"session_start", "session_end", "progress", "design", "error", "business", "resource", "ad", "perf",
	]
	static let named = ["progress", "design", "business", "resource", "ad", "perf"]
	static let status: [String: [String]] = [
		"progress": ["start", "complete", "fail"],
		"resource": ["source", "sink"],
		"ad": ["show", "click", "reward", "fail"],
		"error": ["info", "warning", "error", "critical"],
	]
	static let queueFile = "mw_q"
	static let installFile = "mw_id"
	static let optOutFile = "mw_off"
	static let configFile = "mw_cfg"
	static let abFile = "mw_ab"
	/// The `perf` event names every SDK shares (PERF_BOOT and PERF_MEMORY in sdk/wire.ts).
	static let perfBoot = "boot"
	static let perfMemory = "memory_mb"
	static let memoryInterval: Double = 60
	/// The most an event number may be: JavaScript's largest safe integer, which the server also accepts.
	static let maxSeq: Int64 = 9_007_199_254_740_991

	/// The OS this runs on, as the contract names it: where it runs, not what it was built for.
	static var platform: String {
		#if os(iOS)
			#if targetEnvironment(macCatalyst)
				return "macos"
			#else
				// An iPad app installed on an Apple-silicon Mac: the player is at a Mac.
				return ProcessInfo.processInfo.isiOSAppOnMac ? "macos" : "ios"
			#endif
		#elseif os(macOS)
			return "macos"
		#elseif os(tvOS)
			return "tvos"
		#elseif os(visionOS)
			return "visionos"
		#elseif os(Linux)
			return "linux"
		#elseif os(Windows)
			return "windows"
		#elseif os(Android)
			return "android"
		#else
			return "other"
		#endif
	}
}

/// A value guarded by a lock, for state that every thread may touch.
final class Locked<T>: @unchecked Sendable {  // unchecked: `value` is only read and written while `lock` is held
	private let lock = NSLock()
	private var stored: T
	init(_ value: T) { stored = value }
	var value: T { lock.withLock { stored } }
	/// An exception can interrupt the thread that holds this lock.
	func tryUpdate<R>(_ f: (inout T) -> R) -> R? {
		guard lock.try() else { return nil }
		defer { lock.unlock() }
		return f(&stored)
	}
	func update<R>(_ f: (inout T) throws -> R) rethrows -> R {
		lock.lock()
		defer { lock.unlock() }
		return try f(&stored)
	}
}

// MARK: - Events

struct Event: Codable, Equatable, Sendable {
	var type: String
	var name: String?
	var status: String?
	var value: Double?
	var item: String?
	var currency: String?
	var fields: [String: MaywindField]?
	var detail: String?
	// The event's number within its session, set when the event is queued and kept when it is saved and resent.
	var n: Int64?
	var ts: Int64 = 0
	// The session and version it happened in: kept in the queue, left out of what is sent.
	var s: String?
	var v: String?

	init(
		_ type: String, name: String? = nil, status: String? = nil, value: Double? = nil, item: String? = nil,
		currency: String? = nil, fields: [String: MaywindField]? = nil, detail: String? = nil
	) {
		self.type = type
		self.name = name
		self.status = status
		self.value = value
		self.item = item
		self.currency = currency
		self.fields = fields
		self.detail = detail
	}
}

/// Names of events, stages, items and experiments: letters, digits and `_ . : / -`, 1 to 64 characters.
func isName(_ s: String) -> Bool {
	(1...64).contains(s.utf8.count)
		&& s.utf8.allSatisfy { b in
			(b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || "_.:/-".utf8.contains(b)
		}
}

/// Control characters and line separators, which never belong in an error message.
func isControl(_ c: Unicode.Scalar) -> Bool {
	c.value <= 0x1F || (0x7F...0x9F).contains(c.value) || c.value == 0x2028 || c.value == 0x2029
}

/// A URL runs to whitespace, `)` included, so a `)` can't end it before its query. Before its query, a scheme ends it
/// (R2-39): a URL joined to it or nested in its path starts there, as a new match, and loses its own credentials. After
/// the query nothing splits. The match never backtracks, and the scheme check looks at most 35 characters ahead, so the
/// work stays linear. The scheme's letters are spelled out, without the caseless option: ICU's caseless `[a-z]` also
/// matches the Kelvin sign and the long s, which JavaScript's doesn't.
private let schemePattern = #"[A-Za-z][A-Za-z0-9+.-]{0,31}://"#
private let urlPattern = try! NSRegularExpression(
	pattern: schemePattern + #"(?:(?!"# + schemePattern + #")[^\s\uFEFF?#])*(?:[?#][^\s\uFEFF]*)?"#)

/// R2-38, one scan over what follows `://`, as sdk/wire.ts does it. The authority runs to the first `/`; the query
/// starts at the first `?` or `#`. An `@` in the authority at or after that start can't be told apart from an `@` in a
/// query, so all of the URL goes. Otherwise credentials go, through the last `@` of the authority, then the query.
/// Scalars, not characters: a combining mark after `?` must not hide it inside one grapheme.
private func redactURL(_ url: [Unicode.Scalar]) -> [Unicode.Scalar] {
	// The scheme has no colon, so the first one ends it.
	guard let colon = url.firstIndex(of: ":") else { return url }
	let host = colon + 3
	var query: Int?
	var at: Int?
	var i = host
	while i < url.count, url[i] != "/" {
		if url[i] == "@" {
			if query != nil { return Array(url[..<host]) + "redacted".unicodeScalars }
			at = i
		} else if query == nil, url[i] == "?" || url[i] == "#" {
			query = i
		}
		i += 1
	}
	// No query in the authority: it starts in the path, if anywhere.
	let end = query ?? url[i...].firstIndex { $0 == "?" || $0 == "#" } ?? url.count
	return Array(url[..<host]) + url[(at.map { $0 + 1 } ?? host)..<end]
}

/// Redact every URL in the text by R2-38.
private func redactURLs(_ text: String) -> String {
	let ns = text as NSString
	var out = ""
	var last = 0
	for m in urlPattern.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
		let url = redactURL(Array(ns.substring(with: m.range).unicodeScalars))
		out += ns.substring(with: NSRange(location: last, length: m.range.location - last))
			+ String(String.UnicodeScalarView(url))
		last = m.range.location + m.range.length
	}
	return out + ns.substring(from: last)
}

/// Cut to twice the limit in scalars; when that cut a longer text, drop the trailing partial token (it may be a private
/// path without its closing separator). Whitespace is JavaScript's `\s`, as in sdk/wire.ts.
func boundErrorText(_ text: String, _ limit: Int) -> String {
	var scalars = Array(text.unicodeScalars.prefix(2 * limit + 1))
	if scalars.count > 2 * limit {
		scalars.removeLast()
		while let c = scalars.last, !isJSSpace(c) { scalars.removeLast() }
	}
	return String(String.UnicodeScalarView(scalars))
}

private func isJSSpace(_ c: Unicode.Scalar) -> Bool { isJSSpace(c.value) }

private func isJSSpace(_ c: UInt32) -> Bool {
	switch c {
	case 0x9...0xD, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF: return true
	default: return false
	}
}

/// JavaScript's whitespace, which its `trim` removes (and Foundation's sets differ from: U+200B, U+0085).
let jsWhitespace = CharacterSet(
	charactersIn: "\u{9}\u{A}\u{B}\u{C}\u{D} \u{A0}\u{1680}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}"
).union(CharacterSet(charactersIn: "\u{2000}"..."\u{200A}"))

/// What follows a home folder's prefix (`/Users/`, `C:\Users\`) at `start`, as sdk/wire.ts reads it, in UTF-16 units
/// as JavaScript counts them: the length of the folder's name and whether a separator follows it. Before a separator a
/// name is 1 to 64 units of anything but a line break, a separator, a colon, a double quote or a parenthesis; at the end
/// of a path it is 1 to 64 units without whitespace, a separator, a quote or `)`, followed by a quote, `)`, whitespace
/// or the end of the text.
private func homeName(_ u: [UInt16], _ start: Int, windows: Bool) -> (length: Int, folder: Bool)? {
	func run(_ excluded: (UInt16) -> Bool) -> Int {
		var i = start
		while i < u.count, i - start < 64, !excluded(u[i]) { i += 1 }
		return i - start
	}
	let separator = { (c: UInt16) in c == 0x2F || (windows && c == 0x5C) }
	let folder = run { c in
		switch c {
		case 0x5C, 0x2F, 0x0A, 0x3A, 0x22, 0x28, 0x29: return true
		default: return false
		}
	}
	if folder > 0, start + folder < u.count, separator(u[start + folder]) { return (folder, true) }
	let quote = { (c: UInt16) in c == 0x27 || c == 0x22 || c == 0x29 }
	let end = run { $0 == 0x5C || $0 == 0x2F || quote($0) || isJSSpace(UInt32($0)) }
	guard end > 0 else { return nil }
	let next = start + end
	return next == u.count || quote(u[next]) || isJSSpace(UInt32(u[next])) ? (end, false) : nil
}

// The ASCII words redaction looks for, as UTF-16 code units, built once: matching compares code units in place, with
// no String or Array made per position. The caseless ones are lower case.
private let fileSlashes = Array("file:///".utf16)
private let usersWord = Array("users".utf16)
private let unixUsers = Array("/Users/".utf16)
private let unixHome = Array("/home/".utf16)
private let homeTilde = Array("~".utf16)
private let windowsTilde = Array("~\\".utf16)
private let fileTilde = Array("file://~".utf16)
private let fileTildeSlash = Array("file://~/".utf16)

/// Whether `word` is at `i`. Caseless folds ASCII letters only, as JavaScript's `i` flag does for an ASCII pattern:
/// `İ` (U+0130) never matches `i`, nor the Kelvin sign `k`.
private func starts(_ u: [UInt16], _ i: Int, _ word: [UInt16], caseless: Bool = false) -> Bool {
	guard i + word.count <= u.count else { return false }
	for k in 0..<word.count {
		var c = u[i + k]
		if caseless, c >= 0x41, c <= 0x5A { c |= 0x20 }
		if c != word[k] { return false }
	}
	return true
}

/// `C:\Users\` or `c:/users/` at `i`, as sdk/wire.ts matches it.
private func windowsHome(_ u: [UInt16], _ i: Int) -> Bool {
	let slash = { (c: UInt16) in c == 0x2F || c == 0x5C }
	let letter = { (c: UInt16) in (0x41...0x5A).contains(c) || (0x61...0x7A).contains(c) }
	return i + 9 <= u.count && letter(u[i]) && u[i + 1] == 0x3A && slash(u[i + 2])
		&& starts(u, i + 3, usersWord, caseless: true) && slash(u[i + 8])
}

/// Home folders become `~`, in three passes as sdk/wire.ts runs them, each over the last one's output:
/// `file:///C:/Users/`, then `C:\Users\`, then `/Users/` and `/home/`. A Windows folder's separator goes with it; a
/// Unix one stays, as the start of what follows.
private func redactHomes(_ text: String) -> String {
	var u = Array(text.utf16)
	for pass in 0..<3 {
		var out: [UInt16] = []
		out.reserveCapacity(u.count)
		var i = 0
		while i < u.count {
			let prefix: Int? =
				switch pass {
				case 0: starts(u, i, fileSlashes, caseless: true) && windowsHome(u, i + 8) ? 17 : nil
				case 1: windowsHome(u, i) ? 9 : nil
				default: starts(u, i, unixUsers) ? 7 : starts(u, i, unixHome) ? 6 : nil
				}
			if let prefix, let (length, folder) = homeName(u, i + prefix, windows: pass < 2) {
				out += pass == 0 ? (folder ? fileTildeSlash : fileTilde) : pass == 1 && folder ? windowsTilde : homeTilde
				i += prefix + length + (pass < 2 && folder ? 1 : 0)
				continue
			}
			out.append(u[i])
			i += 1
		}
		u = out
	}
	return String(decoding: u, as: UTF16.self)
}

/// Match the reference SDK's privacy rules before truncating either messages or stacks.
func redactErrorText(_ text: String) -> String {
	redactHomes(redactURLs(text))
}

/// Keep stack lines and tabs, normalize line endings, then bound Unicode scalars.
func cleanDetail(_ text: String) -> String {
	let bounded = boundErrorText(text, Contract.maxDetail)
	// Literal: compared as Characters, CR LF followed by a combining mark, or CR before an emoji modifier, never match.
	let normalized = bounded.replacingOccurrences(of: "\r\n", with: "\n", options: .literal)
		.replacingOccurrences(of: "\r", with: "\n", options: .literal)
	let scalars = normalized.unicodeScalars.map { c -> Unicode.Scalar in
		if c.value == 0x2028 || c.value == 0x2029 { return "\n" }
		return isControl(c) && c != "\n" && c != "\t" ? " " : c
	}
	return String(String.UnicodeScalarView(redactErrorText(String(String.UnicodeScalarView(scalars))).unicodeScalars.prefix(Contract.maxDetail)))
}

/// Bound the work before cleaning controls and redacting private text, as the wire contract does.
func cleanMessage(_ text: String) -> String {
	let bounded = boundErrorText(text, Contract.maxMessage)
	let cleaned = bounded.replacingOccurrences(of: #"[\u0000-\u001f\u007f-\u009f\u2028\u2029]+"#, with: " ", options: .regularExpression)
	let redacted = redactErrorText(cleaned).trimmingCharacters(in: jsWhitespace)
	let result = String(String.UnicodeScalarView(redacted.unicodeScalars.prefix(Contract.maxMessage)))
	// The whole text is read only when cleaning left nothing, and only up to its first printable scalar: a regex over
	// all of it took seconds for a long message on Linux.
	if result.isEmpty, text.unicodeScalars.contains(where: { !isControl($0) && !jsWhitespace.contains($0) }) {
		return messageTooLong
	}
	return result
}

/// The endpoint with its trailing slashes dropped, then the path, as sdk/maywind.ts joins them. appendingPathComponent
/// kept "//v1/c" for an endpoint ending in "/" on macOS 15.
func endpointURL(_ endpoint: URL, _ path: String) -> URL {
	var base = endpoint.absoluteString
	while base.hasSuffix("/") { base.removeLast() }
	return URL(string: base + path)!
}

/// Stand-in for a message that cleaning dropped whole (one long token); same text as sdk/wire.ts.
let messageTooLong = "Message too long to keep"

/// Why the server would refuse this event, or nil when it is fine: `problem()` in sdk/wire.ts. The server refuses a
/// whole batch for one bad event, so the SDK drops such an event before queueing it.
func problem(_ e: Event) -> String? {
	let type = e.type
	if !Contract.eventTypes.contains(type) { return "bad event type" }
	if let n = e.n, n < 0 || n > Contract.maxSeq { return "bad n" }
	if let v = e.value, !v.isFinite { return "bad value" }
	if let item = e.item, !isName(item) { return "bad item" }
	if Contract.named.contains(type), !(e.name.map(isName) ?? false) { return "bad name" }
	if let allowed = Contract.status[type] {
		// An error with no status is an "error".
		let ok = (type == "error" && e.status == nil) || (e.status.map(allowed.contains) ?? false)
		if !ok { return "bad status" }
	}
	// JS's trim also takes the byte order mark.
	let blank = { (s: String) in
		s.unicodeScalars.allSatisfy { isControl($0) || $0.properties.isWhitespace || $0.value == 0xFEFF }
	}
	if type == "error", e.name.map(blank) ?? true { return "bad error message" }
	if e.detail != nil && type != "error" { return "detail is only for errors" }
	if type == "business" {
		guard let v = e.value, v >= 0 else { return "business needs a value >= 0" }
		let iso = { (c: String) in c.utf8.count == 3 && c.utf8.allSatisfy { $0 >= 65 && $0 <= 90 } }
		if !(e.currency.map(iso) ?? false) { return "business needs an ISO 4217 currency" }
	}
	if type == "resource", !((e.value ?? 0) > 0) { return "resource needs a value > 0" }
	if type == "perf", !((e.value ?? -1) >= 0) { return "perf needs a value >= 0" }
	if let fields = e.fields {
		if fields.count > Contract.maxFields { return "too many fields" }
		for (key, value) in fields {
			if !isName(key) { return "bad field name" }
			if case .number(let n) = value, !n.isFinite { return "bad field value" }
		}
	}
	return nil
}

/// How many events from the front of the queue go in the next batch: the leading run with one session and one version
/// (the server takes one of each per batch), at most 100, within `maxBatchBytes`. Each item is (session, version, the
/// event's encoded JSON in bytes); `overhead` is the batch's JSON with no events, so k events take overhead, their
/// bytes and k - 1 commas. The first event always goes: one over the budget goes alone.
func leadingRun(_ queue: [(String, String, Int)], overhead: Int) -> Int {
	guard let (s, v, _) = queue.first else { return 0 }
	var size = overhead - 1
	var n = 0
	for (es, ev, bytes) in queue.prefix(Contract.maxEvents) {
		guard es == s, ev == v else { break }
		size += bytes + 1
		if n > 0, size > Contract.maxBatchBytes { break }
		n += 1
	}
	return n
}

/// How many of the oldest events to drop so the saved queue keeps within `maxQueue` events and `maxQueueBytes` of
/// encoded JSON (`[`, the events joined by commas, `]`). `bytes` is each event's JSON as saved, oldest first.
func queueOverflow(_ bytes: [Int]) -> Int {
	var drop = max(0, bytes.count - Contract.maxQueue)
	var size = 1 + bytes[drop...].reduce(0) { $0 + $1 + 1 }
	while size > Contract.maxQueueBytes {
		size -= bytes[drop] + 1
		drop += 1
	}
	return drop
}

// MARK: - Remote config and A/B variants

/// Any JSON value: what remote config holds.
enum JSON: Codable, Equatable, Sendable {
	case null
	case bool(Bool)
	case number(Double)
	case string(String)
	case array([JSON])
	case object([String: JSON])

	init(from decoder: any Decoder) throws {
		let c = try decoder.singleValueContainer()
		if c.decodeNil() {
			self = .null
		} else if let b = try? c.decode(Bool.self) {
			self = .bool(b)
		} else if let n = try? c.decode(Double.self) {
			self = .number(n)
		} else if let s = try? c.decode(String.self) {
			self = .string(s)
		} else if let a = try? c.decode([JSON].self) {
			self = .array(a)
		} else {
			self = .object(try c.decode([String: JSON].self))
		}
	}

	func encode(to encoder: any Encoder) throws {
		var c = encoder.singleValueContainer()
		switch self {
		case .null: try c.encodeNil()
		case .bool(let b): try c.encode(b)
		case .number(let n): try c.encode(n)
		case .string(let s): try c.encode(s)
		case .array(let a): try c.encode(a)
		case .object(let o): try c.encode(o)
		}
	}
}

struct Remote: Decodable {
	var values: [String: JSON]?
	var experiments: [Experiment]?
}

struct Experiment: Decodable {
	var id: String
	var variants: [Variant]
}

struct Variant: Decodable {
	var name: String
	var weight: Double
	var values: [String: JSON]?
}

/// FNV-1a: a stable hash, so an install always lands in the same variant without the server knowing who it is.
// ponytail: over UTF-8 bytes where the TS SDK hashes UTF-16 code units. Install and experiment ids are ASCII, where the
// two are the same; the contract's assign cases catch any difference.
func fnv1a(_ s: String) -> UInt32 {
	s.utf8.reduce(2_166_136_261 as UInt32) { h, b in (h ^ UInt32(b)) &* 16_777_619 }
}

/// The variant an install gets: a point on the weights, picked by the hash of install and experiment.
func variantFor(_ install: String, _ exp: Experiment) -> Variant? {
	let total = exp.variants.reduce(0) { $0 + $1.weight }
	var x = (Double(fnv1a("\(install):\(exp.id)")) / 4_294_967_296) * total
	return exp.variants.first {
		x -= $0.weight
		return x < 0
	} ?? exp.variants.first
}

// MARK: - The SDK's state

/// Frame rate since the game last went to the background.
struct Frames {
	var n = 0
	var slow = 0
	var ms = 0.0
	var last: Double?

	mutating func tick(_ seconds: Double) {
		if let last {
			let dt = (seconds - last) * 1000
			n += 1
			ms += dt
			if dt > 50 { slow += 1 }
		}
		last = seconds
	}
}

struct State {
	/// Each queued event with its id and its encoded JSON as saved, in bytes.
	var queue: [(id: Int, e: Event, bytes: Int)] = []
	var nextId = 0
	/// The next event number in this session: 0 at its start, then up by 1 per queued event.
	var seq: Int64 = 0
	var session = ""
	var sessionStart: Int64 = 0
	var pausedAt: Int64?
	var optedOut = false
	/// The config download was skipped because the player had opted out: it is made when they opt back in.
	var configSkipped = false
	var values: [String: JSON] = [:]
	var assigned: [String: String] = [:]
	var frames = Frames()
	/// When this session started on the monotonic clock (seconds), and whether `boot` has been sent in it.
	var bootStart: Double = 0
	var bootSent = false
	var lastMemory: Double?
	var warned = false
	/// Failed sends in a row, and flush intervals since the last try.
	var failures = 0
	var ticks = 0
	var dirty = false
	var loaded = false
	var waiters: [CheckedContinuation<Void, Never>] = []
	var listeners: [(Int, @Sendable () -> Void)] = []
}

/// An event's encoded JSON as the queue file saves it, in bytes.
func savedBytes(_ e: Event) -> Int { (try? JSONEncoder().encode(e).count) ?? 0 }

/// After how many flush intervals the timer sends again (`retryTicks` in sdk/wire.ts): the next one, or after failed
/// sends in a row the 2nd, 4th, 8th..., at most `Contract.retryMax` later.
func retryTicks(_ failures: Int, every interval: TimeInterval) -> Int {
	max(1, min(1 << min(failures, 20), Int(Contract.retryMax / interval)))
}

func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

/// A clock that only goes forward, in seconds.
func uptime() -> Double { ProcessInfo.processInfo.systemUptime }

func memoryEvent(_ mb: Double) -> Event {
	Event("perf", name: Contract.perfMemory, value: (mb * 10).rounded() / 10)
}

/// This process's memory footprint in MB, where the platform tells it.
func residentMB() -> Double? {
	#if canImport(Darwin)
		var info = task_vm_info_data_t()
		var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
		let result = withUnsafeMutablePointer(to: &info) { pointer in
			pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
				task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
			}
		}
		return result == KERN_SUCCESS ? Double(info.phys_footprint) / 1_048_576 : nil
	#else
		return nil
	#endif
}

func randomId() -> String {
	var g = SystemRandomNumberGenerator()
	return (0..<16).map { _ in String(format: "%02x", UInt8.random(in: 0...255, using: &g)) }.joined()
}

/// Waits for a request on the SDK's own queue, where blocking is the point: one send at a time, in order.
final class Reply: @unchecked Sendable {  // unchecked: written once by the session before `done` is signalled
	var status = 0
	var data = Data()
	let done = DispatchSemaphore(value: 0)
}

final class Core: @unchecked Sendable {  // unchecked: `state` is only touched while `lock` is held
	let key: String
	let version: String
	let endpoint: URL
	let dir: URL
	let install: String
	let session: URLSession
	/// Where sends and the timer run, one thing at a time.
	let queue = DispatchQueue(label: "app.maywind.sdk")
	/// Where `onConfig` functions run.
	let callbacks: DispatchQueue
	/// Whether the timer samples resident memory.
	let memory: Bool
	private let lock = NSLock()
	private var state = State()
	private var timer: DispatchSourceTimer?

	init(
		key: String, version: String, endpoint: URL, directory: URL?, session: URLSession = .shared,
		callbacks: DispatchQueue = .main, memory: Bool = true, previousKeys: [String] = []
	) throws {
		guard !key.isEmpty, !version.isEmpty else { throw Maywind.StartError.missingKeyOrVersion }
		self.key = key
		self.version = version
		self.endpoint = endpoint
		self.session = session
		self.callbacks = callbacks
		self.memory = memory
		let fm = FileManager.default
		// ponytail: tvOS keeps no Application Support between launches, so there the folder is Caches, which the
		// system may empty; a lost queue there costs unsent events, nothing more.
		#if os(tvOS)
			let base = fm.urls(for: .cachesDirectory, in: .userDomainMask)[0]
		#else
			let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
		#endif
		dir = directory ?? Core.ownFolder(base: base, key: key, previousKeys: previousKeys)
		do {
			try fm.createDirectory(at: dir, withIntermediateDirectories: true)
		} catch {
			throw Maywind.StartError.dataDirectory(error)
		}
		let saved = Core.read(dir, Contract.installFile)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
		install = saved.isEmpty ? randomId() : saved
		if saved.isEmpty { Core.write(dir, Contract.installFile, install) }
		// A damaged queue is dropped: starting empty beats not starting.
		let queued =
			Core.read(dir, Contract.queueFile).flatMap { try? JSONDecoder().decode([Event].self, from: Data($0.utf8)) }
			?? []
		state.queue = queued.enumerated().map { (id: $0.offset, e: $0.element, bytes: savedBytes($0.element)) }
		state.nextId = queued.count
		state.optedOut = Core.read(dir, Contract.optOutFile) == "1"
		if let cached = Core.read(dir, Contract.configFile),
			let remote = try? JSONDecoder().decode(Remote.self, from: Data(cached.utf8))
		{
			apply(remote)
		}
		locked { startSession(&$0) }
	}

	/// `maywind/<key>` under `base`. After a key change an earlier key's folder is renamed to this key's. One that can't
	/// be renamed is used where it is: starting afresh would forget the player's opt-out.
	static func ownFolder(base: URL, key: String, previousKeys: [String]) -> URL {
		let fm = FileManager.default
		let root = base.appendingPathComponent("maywind")
		func safe(_ key: String) -> String {
			key.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
		}
		let own = root.appendingPathComponent(safe(key))
		guard !fm.fileExists(atPath: own.path) else { return own }
		let earlier = previousKeys.map(safe).filter { !$0.isEmpty }.map { root.appendingPathComponent($0) }
		guard let old = earlier.first(where: { fm.fileExists(atPath: $0.path) }) else { return own }
		do { try fm.moveItem(at: old, to: own) } catch { return old }
		return own
	}

	func locked<R>(_ f: (inout State) -> R) -> R {
		lock.lock()
		defer { lock.unlock() }
		return f(&state)
	}

	static func read(_ dir: URL, _ name: String) -> String? {
		try? String(contentsOf: dir.appendingPathComponent(name), encoding: .utf8)
	}

	/// Atomic: a crash mid-write never leaves a damaged file.
	static func write(_ dir: URL, _ name: String, _ text: String) {
		try? Data(text.utf8).write(to: dir.appendingPathComponent(name), options: .atomic)
	}

	/// One flush interval has passed: whether the timer sends now, or waits longer after failed sends.
	func tick(every interval: TimeInterval) -> Bool {
		locked { st in
			st.ticks += 1
			return st.ticks >= retryTicks(st.failures, every: interval)
		}
	}

	/// The config download, then a send every 10 seconds, or less often while sends fail.
	func run(every interval: TimeInterval = Contract.flushInterval) {
		queue.async {
			self.loadConfig()
			self.send(wait: 30)
		}
		let t = DispatchSource.makeTimerSource(queue: queue)
		t.schedule(deadline: .now() + interval, repeating: interval)
		t.setEventHandler { [weak self] in
			guard let self else { return }
			if self.tick(every: interval) { self.send(wait: 30) }
			self.tickMemory(at: uptime(), read: residentMB)
			self.save()
		}
		t.resume()
		timer = t
	}

	/// Skip capture when a crash interrupts SDK state mutation on this thread.
	func capture(_ event: Event) -> Bool {
		guard lock.try() else { return false }
		guard !state.optedOut else {
			lock.unlock()
			return false
		}
		push(&state, event)
		let data = try? JSONEncoder().encode(state.queue.map(\.e))
		state.dirty = false
		lock.unlock()
		if let data { Core.write(dir, Contract.queueFile, String(decoding: data, as: UTF8.self)) }
		return true
	}

	func push(_ e: Event) {
		locked { push(&$0, e) }
	}

	private func push(_ st: inout State, _ event: Event) {
		guard !st.optedOut else { return }
		if let why = problem(event) {
			print("maywind: dropped a \(event.type) event: \(why)")
			return
		}
		var e = event
		if e.type == "error", let name = e.name {
			e.name = cleanMessage(name)
		}
		if let detail = e.detail {
			let cleaned = cleanDetail(detail)
			e.detail = cleaned.isEmpty ? nil : cleaned
		}
		if let fields = e.fields {
			e.fields = fields.isEmpty ? nil : fields.mapValues { value in
				if case .string(let text) = value {
					let cleaned = text.replacingOccurrences(
						of: #"[\u0000-\u001f\u007f-\u009f\u2028\u2029]+"#, with: " ", options: .regularExpression)
					return .string(String(String.UnicodeScalarView(cleaned.unicodeScalars.prefix(Contract.maxFieldText))))
				}
				return value
			}
		}
		e.n = st.seq
		st.seq += 1
		e.ts = nowMs()
		e.s = st.session
		e.v = version
		st.queue.append((id: st.nextId, e: e, bytes: savedBytes(e)))
		st.nextId += 1
		// The newest events within maxQueue and maxQueueBytes: the oldest matter least.
		st.queue.removeFirst(queueOverflow(st.queue.map(\.bytes)))
		st.dirty = true
	}

	private func startSession(_ st: inout State) {
		st.session = randomId()
		st.seq = 0
		st.sessionStart = nowMs()
		st.bootStart = uptime()
		st.bootSent = false
		push(&st, Event("session_start"))
	}

	/// Sends `boot`, the time since the session started, the first time it is called in a session.
	func playable(at now: Double = uptime()) {
		locked { st in
			guard !st.bootSent else { return }
			st.bootSent = true
			let ms = (now - st.bootStart) * 1000
			push(&st, Event("perf", name: Contract.perfBoot, value: (max(ms, 0) * 1000).rounded() / 1000))
		}
	}

	/// The timer's memory step: nothing happens when automatic memory is off.
	func tickMemory(at now: Double, read: () -> Double?) {
		if memory { sampleMemory(at: now, read: read) }
	}

	/// Queues the process's resident memory once 60 seconds have passed since the last sample, unless paused.
	func sampleMemory(at now: Double, read: () -> Double?) {
		locked { st in
			let last = st.lastMemory ?? st.bootStart
			guard st.pausedAt == nil, now - last >= Contract.memoryInterval else { return }
			st.lastMemory = now
			if let mb = read() { push(&st, memoryEvent(mb)) }
		}
	}

	func save() {
		let text: String? = locked { st in
			guard st.dirty else { return nil }
			st.dirty = false
			let data = try? JSONEncoder().encode(st.queue.map(\.e))
			return data.map { String(decoding: $0, as: UTF8.self) } ?? "[]"
		}
		if let text { Core.write(dir, Contract.queueFile, text) }
	}

	// MARK: config

	func ready() async {
		await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
			let now: Bool = locked { st in
				if st.loaded { return true }
				st.waiters.append(c)
				return false
			}
			if now { c.resume() }
		}
	}

	func config<T: Decodable>(_ key: String, as: T.Type) -> T? {
		guard let v = locked({ $0.values[key] }), let data = try? JSONEncoder().encode(v) else { return nil }
		return try? JSONDecoder().decode(T.self, from: data)
	}

	func addListener(_ f: @escaping @Sendable () -> Void) -> Int {
		locked { st in
			let id = (st.listeners.last?.0 ?? 0) + 1
			st.listeners.append((id, f))
			return id
		}
	}

	func removeListener(_ id: Int) {
		locked { $0.listeners.removeAll { $0.0 == id } }
	}

	private func request(_ req: URLRequest) -> Reply? {
		let reply = Reply()
		var failed = false
		let task = session.dataTask(with: req) { data, res, err in
			if err == nil, let http = res as? HTTPURLResponse {
				reply.status = http.statusCode
				reply.data = data ?? Data()
			}
			reply.done.signal()
		}
		task.resume()
		reply.done.wait()
		failed = reply.status == 0
		return failed ? nil : reply
	}

	/// The request carries the install id, so there is none for a player who opted out.
	func loadConfig() {
		let skip: Bool = locked { st in
			st.configSkipped = st.optedOut
			return st.optedOut
		}
		var url = URLComponents(url: endpointURL(endpoint, Contract.configPath), resolvingAgainstBaseURL: false)
		url?.percentEncodedQuery = Contract.configQuery(
			key: key, install: install, platform: Contract.platform, runtime: Contract.runtime, version: version)
		if !skip, let u = url?.url, let reply = request(URLRequest(url: u, timeoutInterval: 30)), reply.status == 200,
			let remote = try? JSONDecoder().decode(Remote.self, from: reply.data)
		{
			Core.write(dir, Contract.configFile, String(decoding: reply.data, as: UTF8.self))
			apply(remote)
		}
		// Offline: the cached copy stays.
		let waiters = locked { st in
			st.loaded = true
			defer { st.waiters = [] }
			return st.waiters
		}
		for w in waiters { w.resume() }
	}

	func apply(_ r: Remote) {
		let listeners = locked { st in
			st.values = r.values ?? [:]
			st.assigned = [:]
			for exp in r.experiments ?? [] {
				guard let v = variantFor(install, exp) else { continue }
				st.assigned[exp.id] = v.name
				st.values.merge(v.values ?? [:]) { _, new in new }
			}
			return st.listeners.map(\.1)
		}
		for f in listeners { callbacks.async(execute: f) }
	}

	// MARK: sending

	struct Batch: Encodable {
		var key: String
		var install: String
		var session: String
		var platform: String
		var runtime: String
		var version: String
		var events: [Event]
		var sdk: String
		var ab: [String: String]?
	}

	func flush() async {
		await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
			queue.async {
				self.send(wait: 30)
				c.resume()
			}
		}
	}

	/// Sends the queue, a batch at a time, until it is empty or a send fails. A batch the server refuses for good (4xx)
	/// is dropped; one it can't take now (5xx, 429, offline) stays for the next try. Runs on `queue`.
	func send(wait: TimeInterval) {
		let encoder = JSONEncoder()
		encoder.outputFormatting = .sortedKeys
		locked { $0.ticks = 0 }
		while true {
			let next: (ids: [Int], body: Data, ab: String?)? = locked { st in
				guard !st.optedOut, let first = st.queue.first?.e else { return nil }
				let ab = (try? encoder.encode(st.assigned)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
				let report = ab != "{}" && Core.read(dir, Contract.abFile) != ab
				let head = st.queue.prefix(Contract.maxEvents)
				let events = head.map {
					var e = $0.e
					e.s = nil
					e.v = nil
					return e
				}
				var batch = Batch(
					key: key, install: install, session: first.s ?? "", platform: Contract.platform,
					runtime: Contract.runtime, version: first.v ?? "", events: [], sdk: Contract.sdkId,
					ab: report ? st.assigned : nil)
				let overhead = (try? encoder.encode(batch).count) ?? 0
				let n = leadingRun(
					zip(head, events).map { ($0.e.s ?? "", $0.e.v ?? "", (try? encoder.encode($1).count) ?? 0) },
					overhead: overhead)
				batch.events = Array(events.prefix(n))
				guard let body = try? encoder.encode(batch) else { return nil }
				return (st.queue.prefix(n).map(\.id), body, report ? ab : nil)
			}
			guard let next else { return }
			var eventsUrl = URLComponents(
				url: endpointURL(endpoint, Contract.eventsPath), resolvingAgainstBaseURL: false)
			eventsUrl?.percentEncodedQuery = Contract.eventQuery(key: key)
			guard let eventsUrl = eventsUrl?.url else { return }
			var req = URLRequest(url: eventsUrl, timeoutInterval: wait)
			req.httpMethod = "POST"
			req.setValue("text/plain", forHTTPHeaderField: "content-type")
			req.httpBody = next.body
			guard let reply = request(req), reply.status < 500, reply.status != 429 else {
				locked { $0.failures += 1 }
				return  // retry later
			}
			let ok = (200..<300).contains(reply.status)
			let warn: Bool = locked { st in
				st.failures = 0
				// Sent, or refused for good. Matched by id: events may have been dropped from the front meanwhile.
				st.queue.removeAll { next.ids.contains($0.id) }
				st.dirty = true
				defer { if !ok { st.warned = true } }
				return !ok && !st.warned
			}
			// A refusal is nearly always a setup mistake (wrong key, odd version string): say so once.
			if warn { print("maywind: the server refused events: \(String(decoding: reply.data, as: UTF8.self))") }
			if ok, let ab = next.ab { Core.write(dir, Contract.abFile, ab) }
			save()
		}
	}

	// MARK: opting out and the app's lifecycle

	func optOut(_ off: Bool) {
		let load: Bool = locked { st in
			if off {
				st.optedOut = true
				st.queue = []
				// First, so a nearly full disk has room for the choice.
				try? FileManager.default.removeItem(at: dir.appendingPathComponent(Contract.queueFile))
				Core.write(dir, Contract.optOutFile, "1")
				return false
			}
			guard st.optedOut else { return false }
			st.optedOut = false
			try? FileManager.default.removeItem(at: dir.appendingPathComponent(Contract.optOutFile))
			startSession(&st)
			return st.configSkipped
		}
		guard load else { return }
		queue.async {
			self.loadConfig()
			self.send(wait: 30)
		}
	}

	func frame(at seconds: Double) {
		locked { $0.frames.tick(seconds) }
	}

	/// The game went to the background: the session's end and its frame rate, queued and saved.
	func hidden() {
		locked { st in
			guard st.pausedAt == nil else { return }
			let now = nowMs()
			st.pausedAt = now
			let f = st.frames
			st.frames = Frames()
			// Frame rate over the stretch the game was in front, once there is about a second of it.
			if f.n >= 60 {
				let round = { (x: Double) in (x * 1000).rounded() / 1000 }
				push(&st, Event("perf", name: "fps", value: round(Double(f.n) * 1000 / f.ms)))
				push(&st, Event("perf", name: "slow_frames", value: round(Double(f.slow) / Double(f.n) * 100)))
			}
			push(&st, Event("session_end", value: Double(now - st.sessionStart)))
		}
		save()
	}

	/// The game is back. After more than 5 minutes away, a new session starts and the config is downloaded again.
	func shown() {
		let long: Bool = locked { st in
			guard let at = st.pausedAt else { return false }
			st.pausedAt = nil
			guard nowMs() - at > Contract.newSessionAfterMs else { return false }
			startSession(&st)
			return true
		}
		guard long else { return }
		queue.async {
			self.loadConfig()
			self.send(wait: 30)
		}
	}

	/// Sends what is queued, waiting at most `seconds` (also for a send already under way).
	func sendNow(within seconds: TimeInterval) {
		let done = DispatchSemaphore(value: 0)
		queue.async {
			self.send(wait: seconds)
			done.signal()
		}
		_ = done.wait(timeout: .now() + seconds)
		save()
	}
}

// MARK: - The app's lifecycle and frame rate

@MainActor
enum Lifecycle {
	nonisolated static func watch(_ core: Core, performance: Bool) {
		DispatchQueue.main.async {
			MainActor.assumeIsolated { observe(core, performance: performance) }
		}
	}

	static func observe(_ core: Core, performance: Bool) {
		let center = NotificationCenter.default
		let on = { (name: Notification.Name, f: @escaping @Sendable () -> Void) in
			_ = center.addObserver(forName: name, object: nil, queue: .main) { _ in f() }
		}
		#if canImport(UIKit)
			on(UIApplication.didEnterBackgroundNotification) {
				core.hidden()
				// Time to finish sending once the app is in the background.
				MainActor.assumeIsolated {
					let id = Locked(UIBackgroundTaskIdentifier.invalid)
					id.update { $0 = UIApplication.shared.beginBackgroundTask { UIApplication.shared.endBackgroundTask(id.value) } }
					core.queue.async {
						core.send(wait: 25)
						DispatchQueue.main.async {
							MainActor.assumeIsolated { UIApplication.shared.endBackgroundTask(id.value) }
						}
					}
				}
			}
			on(UIApplication.willEnterForegroundNotification) { core.shown() }
			on(UIApplication.willTerminateNotification) {
				core.hidden()
				core.sendNow(within: 2)
			}
			if performance { FrameClock.start(core) }
		#elseif canImport(AppKit)
			on(NSApplication.didResignActiveNotification) {
				core.hidden()
				core.queue.async { core.send(wait: 30) }
			}
			on(NSApplication.didBecomeActiveNotification) { core.shown() }
			on(NSApplication.willTerminateNotification) {
				core.hidden()
				core.sendNow(within: 2)
			}
		#endif
	}
}

#if canImport(UIKit)
	/// Counts the frames the screen shows while the game is in front.
	@MainActor
	final class FrameClock: NSObject {
		static var running: FrameClock?
		let core: Core
		init(_ core: Core) { self.core = core }

		static func start(_ core: Core) {
			let clock = FrameClock(core)
			CADisplayLink(target: clock, selector: #selector(tick)).add(to: .main, forMode: .common)
			running = clock
		}

		@objc func tick(_ link: CADisplayLink) { core.frame(at: link.timestamp) }
	}
#endif
