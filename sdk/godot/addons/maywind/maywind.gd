## Maywind for Godot 4.2+: game analytics, remote config and A/B tests, for a Maywind server you run yourself.
##
## A port of the TypeScript SDK (sdk/maywind.ts), which is the reference: the same calls, events, queue, sessions and
## variant pick. Its tests check it against sdk/contract.json, which is written from the TS SDK. Enabling the plugin
## adds this script as the autoload "Maywind".
##
##   Maywind.start({key = "pk_...", version = "1.0.0", endpoint = "https://your-maywind.example"})
##   Maywind.progress("level-3", "complete", score)
##   Maywind.design("shop:open")
##   Maywind.purchase("coin_pack", 1.99, "USD")
##   Maywind.earn("coins", 50, "level_reward")
##   Maywind.spend("coins", 200, "powerup")
##   Maywind.ad("level_end", "show", "admob", 0.01)
##   Maywind.error("Boss fight crashed", "critical")
##   if not Maywind.config_loaded: await Maywind.config_ready
##   var speed = Maywind.config("level6_wind_speed", 1.0)
##   Maywind.config_changed.connect(apply_settings)
##   Maywind.variant("level6_difficulty")   # null when not running
##   Maywind.playable()                     # the game can be played: sends the time since start, once per session
##   Maywind.memory(412.5)                  # resident memory in MB (sampled by itself in debug builds only)
##   Maywind.opt_out(true)
##
## The platform (the OS) and the runtime (browser for a web export, app otherwise) are detected. Frame rate is measured
## from the frames this node sees; the app's focus and pause notifications end sessions and send events.
extends Node

## The first remote config download has finished or failed.
signal config_ready
## Config values arrived or changed.
signal config_changed

# --- the contract (sdk/wire.ts). The tests check every value here against sdk/contract.json.
const EVENTS_PATH := "/v1/e"
const CONFIG_PATH := "/v1/c"
# JavaScript \s includes the byte order mark; PCRE's default \s differs from it.
const ERROR_WHITESPACE := (
	r"\x09-\x0d\x20\x{00a0}\x{1680}\x{2000}-\x{200a}" + r"\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}"
)
## This addon's own version, sent as "godot/<SDK_VERSION>" on every batch. Keep it equal to plugin.cfg's version: the
## tests fail when they differ.
const SDK_VERSION := "0.2.0"
const MAX_EVENTS := 100
const MAX_QUEUE := 500
## The most bytes of encoded JSON one batch may take (a browser's keepalive limit; every SDK keeps to it).
const MAX_BATCH_BYTES := 60000
## The most bytes of encoded JSON the saved queue may take, as well as MAX_QUEUE events.
const MAX_QUEUE_BYTES := 1000000
const MAX_MESSAGE := 300
const MESSAGE_TOO_LONG := "Message too long to keep"
const MAX_DETAIL := 4000
const MAX_FIELDS := 16
const MAX_FIELD_TEXT := 100
## A web export in a program's browser (a crawler, or one with no window) says so in its user agent.
const AUTOMATED := "(?i)(?:^|[^u])bot|crawl|spider|headless"
const FLUSH_INTERVAL_MS := 10000
const RETRY_MAX_MS := 5 * 60 * 1000  # the longest the timer waits before it tries to send again
const NEW_SESSION_AFTER_MS := 5 * 60 * 1000
const EVENT_TYPES := [
	"session_start", "session_end", "progress", "design", "error", "business", "resource", "ad", "perf"
]
const NAMED := ["progress", "design", "business", "resource", "ad", "perf"]
const STATUS := {
	"progress": ["start", "complete", "fail"],
	"resource": ["source", "sink"],
	"ad": ["show", "click", "reward", "fail"],
	"error": ["info", "warning", "error", "critical"],
}
## The perf event names every SDK shares (PERF_BOOT and PERF_MEMORY in sdk/wire.ts).
const PERF_BOOT := "boot"
const PERF_MEMORY := "memory_mb"
const MEMORY_INTERVAL_MS := 60000
const STORAGE := {
	"queue": "mw_q",
	"install": "mw_id",
	"optOut": "mw_off",
	"config": "mw_cfg",
	"ab": "mw_ab",
	"source": "mw_src",
}
## The most an event number may be: JavaScript's largest safe integer, which the server also accepts.
const MAX_SEQ := 9007199254740991

## Whether the first remote config download has finished or failed.
var config_loaded := false

var _started := false
var _key := ""
var _version := ""
var _endpoint := ""
var _dir := ""
var _install := ""
var _source := ""  # where a web player came from on their first visit, when that is known
var _platform := ""
var _runtime := ""
var _performance := true
var _memory := true
var _boot_start := 0  # Time.get_ticks_msec() when this session started
var _boot_sent := false
var _last_memory := -1
var _queue: Array = []
var _sizes: Array = []  # each queued event's JSON as saved, in bytes; worked out again when it falls out of step
var _seq := 0  # the next event number in this session
var _session := ""
var _session_start := 0
var _paused_at := -1
var _opted_out := false
var _config_skipped := false  # the player had opted out at the download: it is made when they opt back in
var _values := {}
var _assigned := {}
var _warned := false
var _dirty := false
var _sending := false
var _failures := 0  # failed sends in a row
var _ticks := 0  # flush intervals since the last try
var _frames := {"n": 0, "slow": 0, "ms": 0.0}
var _http: HTTPRequest
var _config_http: HTTPRequest
var _timer: Timer
var _name_rule := RegEx.create_from_string("^[A-Za-z0-9_.:/-]{1,64}$")
var _control_rule := RegEx.create_from_string("[\\x{0000}-\\x{001f}\\x{007f}-\\x{009f}\\x{2028}\\x{2029}]+")
var _currency_rule := RegEx.create_from_string("^[A-Z]{3}$")


## Starts the SDK: a session, the remote config download, and sending every 10 seconds. Runs once. Options: key,
## version and endpoint (required), performance (default true), memory (sample memory every 60 seconds, default true),
## dir (default user://maywind/<key>), previous_keys (for a build with a new key: the game's earlier keys, newest first,
## so players keep their install id and opt-out; not used with dir), automated (send from a web export that a program
## opened too: a crawler or your own browser tests; default false). Returns false, and sends nothing, when key, version
## or endpoint is missing or a program opened the page.
func start(options: Dictionary) -> bool:
	if _started:
		return true
	var key: String = options.get("key", "")
	var version: String = options.get("version", "")
	if key.is_empty() or version.is_empty():
		push_error("Maywind.start needs key and version")
		return false
	var endpoint = options.get("endpoint")
	if not endpoint:
		push_error("Maywind.start needs endpoint, your deployment's address. Nothing is sent without it.")
		return _stay_off()
	if OS.has_feature("web") and not options.get("automated", false) and _in_automated_browser():
		push_warning("maywind: a program runs this browser, so nothing is sent. The option automated = true sends.")
		return _stay_off()
	_started = true
	_key = key
	_version = version
	_endpoint = String(endpoint).rstrip("/")
	_performance = options.get("performance", true)
	_memory = options.get("memory", true)
	_dir = options.dir if options.has("dir") else _own_dir(key, options.get("previous_keys", []))
	DirAccess.make_dir_recursive_absolute(_dir)
	_platform = detect_platform()
	_runtime = "browser" if OS.has_feature("web") else "app"
	_install = _read(STORAGE.install).strip_edges()
	_source = _read(STORAGE.source)
	if _install.is_empty():
		_install = Crypto.new().generate_random_bytes(16).hex_encode()
		_write(STORAGE.install, _install)
		if _runtime == "browser":  # the first visit
			_source = _visit_source()
			_write(STORAGE.source, _source)
	var saved = _parse(_read(STORAGE.queue))
	if saved is Array:  # a damaged event is dropped: it would stop every send, or take its batch down with it
		for e in saved:
			if e is Dictionary and problem(e) == "" and typeof(e.get("ts")) in [TYPE_FLOAT, TYPE_INT]:
				_queue.append(e)
	_opted_out = _read(STORAGE.optOut) == "1"
	var cached = _parse(_read(STORAGE.config))
	if cached is Dictionary:
		_apply_remote(cached)
	process_mode = Node.PROCESS_MODE_ALWAYS  # keeps sending while the game is paused
	_http = HTTPRequest.new()
	_http.timeout = 30
	add_child(_http)
	_config_http = HTTPRequest.new()
	_config_http.timeout = 30
	add_child(_config_http)
	_timer = Timer.new()
	_timer.wait_time = options.get("flush_interval", FLUSH_INTERVAL_MS / 1000.0)
	_timer.timeout.connect(_tick)
	add_child(_timer)
	_timer.start()
	_start_session()
	_load_config_then_flush()
	return true


## No config is coming: a game waiting for it goes on with its fallbacks.
func _stay_off() -> bool:
	config_loaded = true
	config_ready.emit()
	return false


## Call when the game can be played (menu shown, first level loaded): sends the milliseconds since start, once per
## session. After a new session starts, the next call measures from that session's start.
func playable() -> void:
	_playable_at(Time.get_ticks_msec())


## Reports resident memory in megabytes (one decimal) from the game's own measurement. The SDK also samples it itself
## every 60 seconds while the game is in front in debug builds only (Godot's own allocations; release exports report
## nothing, so call this yourself, for example per level). Start option memory = false turns the sampling off.
func memory(mb: float) -> void:
	_push({type = "perf", name = PERF_MEMORY, value = snappedf(mb, 0.1)})


## Progress through a stage or level: status "start", "complete" or "fail". value is optional: a score, or seconds.
func progress(stage: String, status: String, value: Variant = null, fields: Dictionary = {}) -> void:
	_push({type = "progress", name = stage, status = status, value = value, fields = fields})


## A custom event, such as design("shop:open") or design("boss:damage", 120). Names: letters, digits and _ . : / -,
## up to 64 characters.
func design(event_name: String, value: Variant = null, fields: Dictionary = {}) -> void:
	_push({type = "design", name = event_name, value = value, fields = fields})


## A real-money purchase. amount is in whole currency units (1.99), currency an ISO code ("USD"). place is optional.
func purchase(item: String, amount: float, currency: String, place: Variant = null, fields: Dictionary = {}) -> void:
	_push(
		{type = "business", name = item, value = amount, currency = currency.to_upper(), item = place, fields = fields}
	)


## In-game currency given to the player, such as earn("coins", 50, "level_reward").
func earn(currency: String, amount: float, where: Variant = null, fields: Dictionary = {}) -> void:
	_push({type = "resource", name = currency, status = "source", value = amount, item = where, fields = fields})


## In-game currency the player spent, such as spend("coins", 200, "powerup").
func spend(currency: String, amount: float, where: Variant = null, fields: Dictionary = {}) -> void:
	_push({type = "resource", name = currency, status = "sink", value = amount, item = where, fields = fields})


## An ad event: action "show", "click", "reward" or "fail". revenue is optional, in your main currency.
func ad(
	placement: String, action: String, network: Variant = null, revenue: Variant = null, fields: Dictionary = {}
) -> void:
	_push({type = "ad", name = placement, status = action, value = revenue, item = network, fields = fields})


## An error, cut to 300 characters: severity "info", "warning", "error" or "critical". Written to disk at once.
func error(message: String, severity: String = "error", fields: Dictionary = {}, detail: String = "") -> void:
	var e := {type = "error", name = clean_message(message), status = severity, fields = fields}
	var cleaned := clean_detail(detail)
	if not cleaned.is_empty():  # detail that cleaning empties is left out, as the other SDKs leave it out
		e.detail = cleaned
	_push(e)
	_save()


## A remote config value, or fallback when the key isn't set, nothing has arrived yet, or the value is another type.
func config(key: String, fallback: Variant) -> Variant:
	if not _values.has(key):
		return fallback
	var v = _values[key]
	if fallback == null or typeof(v) == typeof(fallback):
		return v
	# JSON numbers arrive as floats.
	if typeof(fallback) == TYPE_INT and typeof(v) == TYPE_FLOAT and v == floorf(v):
		return int(v)
	if typeof(fallback) == TYPE_FLOAT and typeof(v) == TYPE_INT:
		return float(v)
	return fallback


## The A/B variant this install is in, or null when the experiment isn't running.
func variant(experiment: String) -> Variant:
	return _assigned.get(experiment)


## true: stop sending and drop queued events, remembered across launches. false: start again.
func opt_out(off: bool = true) -> void:
	if not _started:
		return
	if off:
		_opted_out = true
		_queue.clear()
		DirAccess.remove_absolute(_dir.path_join(STORAGE.queue))  # first, so a nearly full disk has room for the choice
		_write(STORAGE.optOut, "1")
	elif _opted_out:
		_opted_out = false
		DirAccess.remove_absolute(_dir.path_join(STORAGE.optOut))
		_start_session()
		if _config_skipped:
			_load_config_then_flush()


## Whether the player has opted out.
func is_opted_out() -> bool:
	return _opted_out


## This install's id, sent with every batch: show it where a player can copy it, so they can ask you to erase what
## this install sent (the game's Setup page in the admin erases an install by it). Empty before start; the same while
## opted out.
func install_id() -> String:
	return _install


## Sends queued events now. Await it to know they went. Failed sends stay queued and are retried later.
func flush() -> void:
	if not _started or _sending:
		return
	_sending = true
	_ticks = 0
	while not _opted_out and not _queue.is_empty():
		var next := _next_batch(_queue)
		var err := _http.request(
			"%s%s?%s" % [_endpoint, EVENTS_PATH, event_query(_key)],
			["content-type: text/plain"],
			HTTPClient.METHOD_POST,
			next.body
		)
		if err != OK:
			_failures += 1
			break
		var reply: Array = await _http.request_completed
		var status: int = reply[1]
		if reply[0] != HTTPRequest.RESULT_SUCCESS or status >= 500 or status == 429:
			_failures += 1
			break  # offline or busy: retry later
		_failures = 0
		# Sent, or refused for good. Matched by identity: events may have been dropped from the front meanwhile.
		var sent: Array = next.events
		_queue = _queue.filter(func(e): return not sent.any(func(s): return is_same(s, e)))
		_dirty = true
		# A refusal is nearly always a setup mistake (wrong key, odd version string): say so once.
		if status >= 300 and not _warned:
			_warned = true
			push_warning("maywind: the server refused events: " + (reply[3] as PackedByteArray).get_string_from_utf8())
		if status < 300 and next.ab != "":
			_write(STORAGE.ab, next.ab)
		_save()
	_save()  # what couldn't be sent waits on disk
	_sending = false


# --- the contract's rules


## Why the server would refuse this event, or "" when it is fine: problem() in sdk/wire.ts. The server refuses a whole
## batch for one bad event, so the SDK drops such an event before queueing it.
func problem(e: Dictionary) -> String:
	var type = e.get("type")
	var event_name = e.get("name")
	var status = e.get("status")
	var value = e.get("value")
	var item = e.get("item")
	var currency = e.get("currency")
	var number := typeof(value) == TYPE_INT or typeof(value) == TYPE_FLOAT
	if not EVENT_TYPES.has(type):
		return "bad event type"
	if e.has("n"):
		var n = e.n
		# Read back from disk, a whole number is a float.
		var whole: bool = (typeof(n) == TYPE_INT) or (typeof(n) == TYPE_FLOAT and is_finite(n) and n == floor(n))
		if not whole or n < 0 or n > MAX_SEQ:
			return "bad n"
	if value != null and (not number or not is_finite(value)):
		return "bad value"
	if item != null and not _is_name(item):
		return "bad item"
	if NAMED.has(type) and not _is_name(event_name):
		return "bad name"
	if STATUS.has(type):
		# An error with no status is an "error".
		var ok: bool = (type == "error" and status == null) or (status is String and STATUS[type].has(status))
		if not ok:
			return "bad status"
	if type == "error" and (not (event_name is String) or _blank(event_name)):
		return "bad error message"
	if e.has("detail"):
		if type != "error":
			return "detail is only for errors"
		if not e.detail is String:
			return "bad detail"
	if type == "business":
		if not number or value < 0:
			return "business needs a value >= 0"
		if not (currency is String) or _currency_rule.search(currency) == null:
			return "business needs an ISO 4217 currency"
	if type == "resource" and (not number or value <= 0):
		return "resource needs a value > 0"
	if type == "perf" and (not number or value < 0):
		return "perf needs a value >= 0"
	return _fields_problem(e.fields) if e.has("fields") else ""


## user://maywind/<key>. After a key change an earlier key's folder is renamed to this key's. One that can't be renamed
## is used where it is: starting afresh would forget the player's opt-out.
static func _own_dir(key: String, previous_keys: Array) -> String:
	var parent := "user://maywind/"
	var own := parent + _folder_name(key)
	if DirAccess.dir_exists_absolute(own):
		return own
	for previous in previous_keys:
		var folder := _folder_name(str(previous))
		if not folder.is_empty() and DirAccess.dir_exists_absolute(parent + folder):
			return own if DirAccess.rename_absolute(parent + folder, own) == OK else parent + folder
	return own


static func _folder_name(key: String) -> String:
	var safe := ""
	for c in key:
		if c == "_" or c == "-" or (c.unicode_at(0) < 128 and (c.is_valid_int() or c.to_upper() != c.to_lower())):
			safe += c
	return safe


static func _error_pattern(pattern: String) -> RegEx:
	return RegEx.create_from_string(pattern.replace(r"\s", ERROR_WHITESPACE))


## R2-38, one scan over what follows ://, as sdk/wire.ts does it. The authority runs to the first /; the query starts
## at the first ? or #. An @ in the authority at or after that start can't be told apart from an @ in a query, so all
## of the URL goes. Otherwise credentials go, through the last @ of the authority, then the query.
static func _redact_url(url: String) -> String:
	var host := url.find("://") + 3
	var query := -1
	var at := -1
	var i := host
	while i < url.length() and url[i] != "/":
		if url[i] == "@":
			if query >= 0:
				return url.substr(0, host) + "redacted"
			at = i
		elif query < 0 and (url[i] == "?" or url[i] == "#"):
			query = i
		i += 1
	# No query in the authority: it starts in the path, if anywhere.
	while query < 0 and i < url.length():
		if url[i] == "?" or url[i] == "#":
			query = i
		i += 1
	if query < 0:
		query = url.length()
	var from := host if at < 0 else at + 1
	return url.substr(0, host) + url.substr(from, query - from)


static func _redact_error_text(text: String) -> String:
	# Match the whole URL first, then redact it in code: one pass, no backtracking. It runs to whitespace, ")"
	# included, so a ")" can't end it before its query. Before its query, a scheme ends it (R2-39): a URL joined to it
	# or nested in its path starts there, as a new match, and loses its own credentials. After the query nothing
	# splits. The scheme check looks at most 35 characters ahead, so the work stays linear. The scheme's letters are
	# ASCII only, as in sdk/wire.ts.
	var scheme := r"[A-Za-z][A-Za-z0-9+.-]{0,31}://"
	# Parts are joined once at the end: adding each to one string would copy it again for every URL.
	var parts := PackedStringArray()
	var last := 0
	for m in _error_pattern(scheme + r"(?:(?!" + scheme + r")[^\s?#])*(?:[?#][^\s]*)?").search_all(text):
		parts.append(text.substr(last, m.get_start() - last))
		parts.append(_redact_url(m.get_string()))
		last = m.get_end()
	parts.append(text.substr(last))
	return _redact_homes("".join(parts))


## Home folders become ~, in three passes as sdk/wire.ts runs them, each over the last one's output: file:///C:/Users/,
## then C:\Users\, then /Users/ and /home/. A Windows folder's separator goes with it; a Unix one stays, as the start of
## what follows.
static func _redact_homes(text: String) -> String:
	for pass_no in 3:
		var out := ""
		var last := 0
		var i := 0
		while i < text.length():
			var prefix := 0
			var c := text.unicode_at(i)
			if pass_no == 0 and (c == 0x66 or c == 0x46) and _caseless_at(text, i, "file:///"):
				prefix = 17 if _windows_home(text, i + 8) else 0
			elif pass_no == 1 and _windows_home(text, i):
				prefix = 9
			elif pass_no == 2 and c == 0x2F:
				prefix = 7 if text.substr(i, 7) == "/Users/" else 6 if text.substr(i, 6) == "/home/" else 0
			var found := _home_name(text, i + prefix, pass_no < 2) if prefix > 0 else []
			if found.is_empty():
				i += 1
				continue
			var folder: bool = found[1]
			var by := "~"
			if pass_no == 0:
				by = "file://~/" if folder else "file://~"
			elif pass_no == 1 and folder:
				by = "~\\"
			out += text.substr(last, i - last) + by
			i += prefix + int(found[0]) + (1 if pass_no < 2 and folder else 0)
			last = i
		text = out + text.substr(last)
	return text


## C:\Users\ or c:/users/ at `i`, as sdk/wire.ts matches it.
static func _windows_home(text: String, i: int) -> bool:
	if i + 9 > text.length():
		return false
	var drive := text.unicode_at(i) | 0x20  # lower case for ASCII letters
	var slash := func(at: int) -> bool: return text[at] == "/" or text[at] == "\\"
	return (
		drive >= 0x61
		and drive <= 0x7A
		and text.unicode_at(i) < 0x80
		and text[i + 1] == ":"
		and slash.call(i + 2)
		and _caseless_at(text, i + 3, "users")
		and slash.call(i + 8)
	)


## Whether the lower-case ASCII `word` is at `i`, folding ASCII letters only, as JavaScript's i flag does for an ASCII
## pattern: to_lower() would turn U+0130 into an "i" that JavaScript never matches.
static func _caseless_at(text: String, i: int, word: String) -> bool:
	if i + word.length() > text.length():
		return false
	for k in word.length():
		var c := text.unicode_at(i + k)
		if c >= 0x41 and c <= 0x5A:
			c |= 0x20
		if c != word.unicode_at(k):
			return false
	return true


## What follows a home folder's prefix at `start`, as sdk/wire.ts reads it, counting UTF-16 units as JavaScript does:
## [the name's length, whether a separator follows], or [] when it is no home folder. Before a separator a name is 1 to
## 64 units of anything but a line break, a separator, a colon, a double quote or a parenthesis; at the end of a path
## it is 1 to 64 units without whitespace, a separator, a quote or ")", followed by a quote, ")", whitespace or the end.
static func _home_name(text: String, start: int, windows: bool) -> Array:
	var folder := _name_run(text, start, true)
	var after := start + folder
	if folder > 0 and after < text.length() and (text[after] == "/" or (windows and text[after] == "\\")):
		return [folder, true]
	var end := _name_run(text, start, false)
	after = start + end
	if end > 0 and (after == text.length() or _ends_name(text.unicode_at(after))):
		return [end, false]
	return []


## The characters from `start` that a name can hold, up to 64 UTF-16 units: a folder's before a separator, or one at the
## end of a path.
static func _name_run(text: String, start: int, before_separator: bool) -> int:
	var i := start
	var units := 0
	while i < text.length():
		var c := text.unicode_at(i)
		var width := 2 if c > 0xFFFF else 1
		var excluded := (
			c in [0x5C, 0x2F, 0x0A, 0x3A, 0x22, 0x28, 0x29]
			if before_separator
			else c == 0x5C or c == 0x2F or _ends_name(c)
		)
		if excluded or units + width > 64:
			break
		units += width
		i += 1
	return i - start


## A quote, ")" or JavaScript whitespace: what ends a home folder at the end of a path.
static func _ends_name(c: int) -> bool:
	return (
		c in [0x27, 0x22, 0x29, 0x20, 0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF]
		or (c >= 9 and c <= 13)
		or (c >= 0x2000 and c <= 0x200A)
	)


## Cut to twice the limit; when that cut a longer text, drop the trailing partial token before it can dodge redaction.
static func _bound_error_text(text: String, limit: int) -> String:
	var cut := text.substr(0, 2 * limit)
	if text.length() <= 2 * limit:
		return cut
	var space := _error_pattern(r"[\s]")
	var end := cut.length()
	while end > 0 and space.search(cut.substr(end - 1, 1)) == null:
		end -= 1
	return cut.substr(0, end)


## Bound work before cleaning controls, then redact and trim with the reference SDK's whitespace.
static func clean_message(text: String) -> String:
	var cleaned := RegEx.create_from_string(r"[\x00-\x1f\x7f-\x9f\x{2028}\x{2029}]+").sub(
		_bound_error_text(text, MAX_MESSAGE), " ", true
	)
	var result := _error_pattern(r"^[\s]+|[\s]+$").sub(_redact_error_text(cleaned), "", true).substr(0, MAX_MESSAGE)
	# Cleaning dropped a real message (one long token): keep the event, with the stand-in sdk/wire.ts uses.
	if result.is_empty() and _error_pattern(r"[^\s\x00-\x1f\x7f-\x9f]").search(text) != null:
		return MESSAGE_TOO_LONG
	return result


## Keep stack lines and tabs; Godot strings are indexed by Unicode scalar.
static func clean_detail(text: String) -> String:
	var normalized := _bound_error_text(text, MAX_DETAIL).replace("\r\n", "\n").replace("\r", "\n")
	var cleaned := ""
	for i in normalized.length():
		var c := normalized.unicode_at(i)
		if c in [0x2028, 0x2029]:
			cleaned += "\n"
		elif (c < 0x20 and c not in [9, 10]) or (c >= 0x7F and c <= 0x9F):
			cleaned += " "
		else:
			cleaned += normalized[i]
	return _redact_error_text(cleaned).substr(0, MAX_DETAIL)


func _fields_problem(fields: Variant) -> String:
	if not fields is Dictionary:
		return "bad field value"
	if fields.size() > MAX_FIELDS:
		return "too many fields"
	for key in fields:
		# Godot 4.7 uses StringName keys for {hero = "mage"} literals; both encode as JSON strings.
		if typeof(key) not in [TYPE_STRING, TYPE_STRING_NAME] or not _is_name(String(key)):
			return "bad field name"
		var v = fields[key]
		if typeof(v) in [TYPE_INT, TYPE_FLOAT]:
			if not is_finite(v):
				return "bad field value"
		elif typeof(v) not in [TYPE_STRING, TYPE_STRING_NAME, TYPE_BOOL]:
			return "bad field value"
	return ""


func _is_name(s: Variant) -> bool:
	return s is String and _name_rule.search(s) != null


## Nothing but control characters, line separators and whitespace (as JS's trim sees it).
func _blank(s: String) -> bool:
	for i in s.length():
		var c := s.unicode_at(i)
		var control := c <= 0x1F or (c >= 0x7F and c <= 0x9F) or c == 0x2028 or c == 0x2029
		var space := (
			(c >= 9 and c <= 13)
			or c in [0x20, 0x85, 0xA0, 0x1680, 0x202F, 0x205F, 0x3000, 0xFEFF]
			or (c >= 0x2000 and c <= 0x200A)
		)
		if not control and not space:
			return false
	return true


## How many events from the front of the queue go in the next batch: the leading run with one session and one version
## (the server takes one of each per batch), at most 100, within MAX_BATCH_BYTES. Each item has "s", "v" and "bytes"
## (the event's encoded JSON); `overhead` is the batch's JSON with no events, so k events take overhead, their bytes and
## k - 1 commas. The first event always goes: one over the budget goes alone.
static func leading_run(queue: Array, overhead: int) -> int:
	var n := 0
	var size := overhead - 1
	while n < queue.size() and n < MAX_EVENTS and queue[n].s == queue[0].s and queue[n].v == queue[0].v:
		size += int(queue[n].bytes) + 1
		if n > 0 and size > MAX_BATCH_BYTES:
			break
		n += 1
	return n


## How many of the oldest events to drop so the saved queue keeps within MAX_QUEUE events and MAX_QUEUE_BYTES of encoded
## JSON ("[", the events joined by commas, "]"). `bytes` is each event's JSON as saved, oldest first.
static func queue_overflow(bytes: Array) -> int:
	var drop := maxi(0, bytes.size() - MAX_QUEUE)
	var size := 1
	for i in range(drop, bytes.size()):
		size += int(bytes[i]) + 1
	while size > MAX_QUEUE_BYTES:
		size -= int(bytes[drop]) + 1
		drop += 1
	return drop


## Encoded JSON in bytes, as the batch and queue budgets count it.
static func _json_bytes(value: Variant) -> int:
	return JSON.stringify(value).to_utf8_buffer().size()


## After how many flush intervals the timer sends again (retryTicks in sdk/wire.ts): the next one, or after failed sends
## in a row the 2nd, 4th, 8th..., at most RETRY_MAX_MS later.
static func retry_ticks(failures: int, interval_ms: float) -> int:
	return maxi(1, mini(1 << mini(failures, 20), int(RETRY_MAX_MS / interval_ms)))


## FNV-1a: a stable hash, so an install always lands in the same variant without the server knowing who it is. Over
## UTF-8 bytes where the TS SDK hashes UTF-16 code units: install and experiment ids are ASCII, where the two agree.
static func fnv1a(s: String) -> int:
	var h := 2166136261
	for b in s.to_utf8_buffer():
		h = ((h ^ b) * 16777619) & 0xFFFFFFFF  # GDScript ints are 64-bit: keep 32
	return h


## The variant an install gets: a point on the weights, picked by the hash of install and experiment.
static func variant_for(install: String, experiment: Dictionary) -> Variant:
	var variants: Array = experiment.get("variants", [])
	if variants.is_empty():
		return null
	var total := 0.0
	for v in variants:
		total += v.weight
	var x := (float(fnv1a(install + ":" + experiment.id)) / 4294967296.0) * total
	for v in variants:
		x -= v.weight
		if x < 0:
			return v
	return variants[0]


## The query of a config request: the key and who is asking (contract: configQuery). uri_encode leaves only
## A-Z a-z 0-9 - _ . ~, the bytes the TS SDK's cases give.
static func config_query(key: String, install: String, platform: String, runtime: String, version: String) -> String:
	return (
		"k=%s&i=%s&p=%s&r=%s&v=%s"
		% [key.uri_encode(), install.uri_encode(), platform.uri_encode(), runtime.uri_encode(), version.uri_encode()]
	)


## The query of an event post: the key, so the server rate-limits before it reads the body (contract: eventQuery).
static func event_query(key: String) -> String:
	return "k=%s" % key.uri_encode()


## The OS: from Godot's own name for it, or on a web export from the browser's. iPadOS Safari says it is a Mac; a Mac
## has no touch screen.
static func detect_platform() -> String:
	if OS.has_feature("web"):
		if OS.has_feature("web_android"):
			return "android"
		if OS.has_feature("web_ios"):
			return "ios"
		if OS.has_feature("web_windows"):
			return "windows"
		if OS.has_feature("web_linuxbsd"):
			return "linux"
		if OS.has_feature("web_macos"):
			var touch = JavaScriptBridge.eval("navigator.maxTouchPoints || 0")
			return "ios" if touch is float and touch > 1 else "macos"
		return "other"
	match OS.get_name():
		"Windows":
			return "windows"
		"macOS":
			return "macos"
		"Linux":
			return "linux"  # the Steam Deck too
		"Android":
			return "android"
		"iOS":
			return "ios"
		"visionOS":
			return "visionos"
	return "other"


## Whether a web export's browser is run by a program, not a player.
static func _in_automated_browser() -> bool:
	return (
		JavaScriptBridge.eval("navigator.webdriver === true") == true
		or is_automated(str(JavaScriptBridge.eval("navigator.userAgent")))
	)


## Whether a user agent is a program's (AUTOMATED in sdk/wire.ts).
static func is_automated(user_agent: String) -> bool:
	return RegEx.create_from_string(AUTOMATED).search(user_agent) != null


static func _visit_source() -> String:
	return source_of(
		str(JavaScriptBridge.eval("new URLSearchParams(location.search).get('utm_source') || ''")),
		str(JavaScriptBridge.eval("document.referrer ? new URL(document.referrer).hostname : ''")),
		str(JavaScriptBridge.eval("location.hostname"))
	)


## Where a web player came from (sourceOf in sdk/wire.ts): the link's utm_source, else the site that linked here, else
## "direct", which a page of the game's own site is too.
static func source_of(campaign: String, referrer: String, host: String) -> String:
	var other := RegEx.create_from_string("[^a-z0-9_.:/-]+")
	var clean := func(s: String) -> String: return other.sub(s.strip_edges().to_lower(), "_", true).left(64)
	var from: String = clean.call(campaign)
	if from == "" and referrer.trim_prefix("www.") != host.trim_prefix("www."):
		from = clean.call(referrer.trim_prefix("www."))
	return from if from != "" else "direct"


# --- the queue, files and sessions


func _now() -> int:
	return int(Time.get_unix_time_from_system() * 1000)


func _push(e: Dictionary) -> void:
	if not _started or _opted_out:
		return
	for k in e.keys():
		if e[k] == null:
			e.erase(k)
	var why := problem(e)
	if why != "":
		push_warning("maywind: dropped a %s event: %s" % [e.type, why])
		return
	if e.has("fields"):
		if e.fields.is_empty():
			e.erase("fields")
		else:
			# Callers may reuse their dictionary; queued values describe the time of the event.
			e.fields = e.fields.duplicate()
			for key in e.fields:
				if typeof(e.fields[key]) in [TYPE_STRING, TYPE_STRING_NAME]:
					e.fields[key] = _control_rule.sub(String(e.fields[key]), " ", true).substr(0, MAX_FIELD_TEXT)
	e.n = _seq
	_seq += 1
	e.ts = _now()
	e.s = _session
	e.v = _version
	if _sizes.size() != _queue.size():  # the queue changed elsewhere (sent, cleared, loaded)
		_sizes = _queue.map(_json_bytes)
	_queue.append(e)
	_sizes.append(_json_bytes(e))
	# The newest events within MAX_QUEUE and MAX_QUEUE_BYTES: the oldest matter least.
	var drop := queue_overflow(_sizes)
	if drop > 0:
		_queue = _queue.slice(drop)
		_sizes = _sizes.slice(drop)
	_dirty = true


func _start_session() -> void:
	_session = Crypto.new().generate_random_bytes(16).hex_encode()
	_seq = 0
	_session_start = _now()
	_boot_start = Time.get_ticks_msec()
	_boot_sent = false
	_push({type = "session_start"})


func _playable_at(now_msec: int) -> void:
	if not _started or _boot_sent:
		return
	_boot_sent = true
	_push({type = "perf", name = PERF_BOOT, value = maxf(now_msec - _boot_start, 0)})


## Queues resident memory once 60 seconds have passed since the last sample, unless paused or turned off. A reading of
## 0 or less means the engine can't tell (release export templates), and sends nothing.
func _sample_memory(now_msec: int, bytes: int) -> void:
	if not _memory or bytes <= 0:
		return
	var last := _last_memory if _last_memory >= 0 else _boot_start
	if _paused_at >= 0 or now_msec - last < MEMORY_INTERVAL_MS:
		return
	_last_memory = now_msec
	memory(bytes / 1048576.0)


## JSON text as data, or null when it isn't JSON (a missing or damaged file).
func _parse(text: String) -> Variant:
	var json := JSON.new()
	return json.data if json.parse(text) == OK else null


func _read(file: String) -> String:
	var path := _dir.path_join(file)
	return FileAccess.get_file_as_string(path) if FileAccess.file_exists(path) else ""


## Through a temporary file, so a crash mid-write never leaves a damaged file.
func _write(file: String, text: String) -> void:
	var path := _dir.path_join(file)
	var f := FileAccess.open(path + ".tmp", FileAccess.WRITE)
	if f == null:
		return
	f.store_string(text)
	f.close()
	DirAccess.rename_absolute(path + ".tmp", path)


func _save() -> void:
	if _dirty:
		_dirty = false
		_write(STORAGE.queue, JSON.stringify(_queue))


func _tick() -> void:
	_ticks += 1
	if _ticks >= retry_ticks(_failures, _timer.wait_time * 1000.0):
		await flush()
	# OS.get_static_memory_usage() counts nothing in release exports and only Godot's own allocations in debug ones.
	if OS.is_debug_build():
		_sample_memory(Time.get_ticks_msec(), OS.get_static_memory_usage())
	_save()


## The next batch from `queue`'s event `from` on: its events (the queue's own), the body to send, and the variants to
## remember once it's sent.
func _next_batch(queue: Array, from: int = 0) -> Dictionary:
	var head := queue.slice(from, from + MAX_EVENTS)
	var wire := []
	for e in head:
		var w: Dictionary = e.duplicate()
		w.erase("s")
		w.erase("v")
		if w.has("n"):
			w.n = int(w.n)
		w.ts = int(w.ts)  # read back from disk, JSON numbers are floats; the server wants whole milliseconds
		wire.append(w)
	var ab := JSON.stringify(_assigned, "", true)
	var report := ab != "{}" and _read(STORAGE.ab) != ab
	var batch := {
		key = _key,
		install = _install,
		session = head[0].get("s", ""),
		platform = _platform,
		runtime = _runtime,
		version = head[0].get("v", ""),
		events = [],
		sdk = "godot/" + SDK_VERSION,
	}
	if _source != "":
		batch.source = _source
	if report:
		batch.ab = _assigned
	var keys := []
	for i in head.size():
		keys.append({s = head[i].get("s", ""), v = head[i].get("v", ""), bytes = _json_bytes(wire[i])})
	var n := leading_run(keys, _json_bytes(batch))
	batch.events = wire.slice(0, n)
	return {events = head.slice(0, n), body = JSON.stringify(batch), ab = ab if report else ""}


# --- remote config


func _load_config_then_flush() -> void:
	await _load_config()
	await flush()


## The request carries the install id, so there is none for a player who opted out.
func _load_config() -> void:
	_config_skipped = _opted_out
	var query := config_query(_key, _install, _platform, _runtime, _version)
	var url := "%s%s?%s" % [_endpoint, CONFIG_PATH, query]
	var err := OK if _opted_out else _config_http.request(url)
	if err == ERR_BUSY:
		return  # the download under way will do
	if not _opted_out and err == OK:
		var reply: Array = await _config_http.request_completed
		if reply[0] == HTTPRequest.RESULT_SUCCESS and reply[1] == 200:
			var text := (reply[3] as PackedByteArray).get_string_from_utf8()
			var remote = _parse(text)
			if remote is Dictionary:
				_write(STORAGE.config, text)
				_apply_remote(remote)
	# Offline: the cached copy stays.
	if not config_loaded:  # a later download only changes values: a game may start at this signal
		config_loaded = true
		config_ready.emit()


func _apply_remote(r: Dictionary) -> void:
	_values = (r.get("values", {}) as Dictionary).duplicate()
	_assigned = {}
	for experiment in r.get("experiments", []):
		var v = variant_for(_install, experiment)
		if v != null:
			_assigned[experiment.id] = v.name
			_values.merge(v.get("values", {}), true)
	config_changed.emit()


# --- the app's lifecycle and frame rate


func _process(delta: float) -> void:
	if not _started or not _performance:
		return
	_frames.n += 1
	_frames.ms += delta * 1000.0
	if delta > 0.05:
		_frames.slow += 1


func _notification(what: int) -> void:
	if not _started:
		return
	match what:
		NOTIFICATION_APPLICATION_FOCUS_OUT, NOTIFICATION_APPLICATION_PAUSED:
			_hidden()
			if OS.has_feature("web"):
				_beacon()
			else:
				flush()
		NOTIFICATION_APPLICATION_FOCUS_IN, NOTIFICATION_APPLICATION_RESUMED:
			_shown()
		NOTIFICATION_WM_CLOSE_REQUEST:
			# Holding the quit for a request would mean switching off auto_accept_quit behind the game's back, so the
			# queue is saved and sent at the next launch.
			_hidden()


## The game went to the background: the session's end and its frame rate, queued and saved.
func _hidden() -> void:
	if _paused_at >= 0:
		return
	_paused_at = _now()
	# Frame rate over the stretch the game was in front, once there is about a second of it.
	if _frames.n >= 60:
		_push({type = "perf", name = "fps", value = snappedf(_frames.n * 1000.0 / _frames.ms, 0.001)})
		_push({type = "perf", name = "slow_frames", value = snappedf(_frames.slow * 100.0 / _frames.n, 0.001)})
	_frames = {"n": 0, "slow": 0, "ms": 0.0}
	_push({type = "session_end", value = _paused_at - _session_start})
	_save()


## The game is back. After more than 5 minutes away, a new session starts and the config is downloaded again.
func _shown() -> void:
	if _paused_at < 0:
		return
	var away := _now() - _paused_at
	_paused_at = -1
	if away > NEW_SESSION_AFTER_MS:
		_start_session()
		_load_config_then_flush()


## On a web export the page may be going away: hand what is queued to the browser, which sends it even then. A beacon
## gives no reply, so the events stay queued and saved until a normal flush has them confirmed; the Worker stores a
## resent event once (by its session and n).
func _beacon() -> void:
	if _sending:
		return  # the send under way stays queued; it goes again next time
	var url := JSON.stringify("%s%s?%s" % [_endpoint, EVENTS_PATH, event_query(_key)])
	for body in _beacon_bodies():
		var js := "navigator.sendBeacon(%s, new Blob([%s], {type: 'text/plain'}))"
		JavaScriptBridge.eval(js % [url, JSON.stringify(body)])
	_dirty = true
	_save()


## The batches a beacon sends: the queue's numbered events, in order. One saved before events had an n can't be told
## from a resent copy, so only the normal flush sends it, once, and then drops it from the queue.
func _beacon_bodies() -> Array[String]:
	var bodies: Array[String] = []
	var numbered := _queue.filter(func(e): return e.has("n"))
	var from := 0
	while from < numbered.size() and not _opted_out:
		var next := _next_batch(numbered, from)
		bodies.append(next.body)
		from += next.events.size()
	return bodies
