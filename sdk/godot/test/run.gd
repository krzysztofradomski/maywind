## The addon against sdk/contract.json (written from the TS SDK), then its behaviour against a fake server. Runs in a
## headless Godot and exits 1 on any failure:
##   godot --headless --path sdk/godot -s test/run.gd
extends SceneTree

const SDK := preload("res://addons/maywind/maywind.gd")
const Fake := preload("res://test/fake.gd")
const ApiTest := preload("res://test/api_test.gd")

var failures := 0
var _current := ""
var _contract: Dictionary
var _errors := ScriptErrors.new()


## Counts script errors. A test a script error stops never reaches its remaining checks, and Godot carries on and exits
## 0, so each one is a failure. Only script errors count: the suite's own push_error calls are expected.
class ScriptErrors:
	extends Logger
	var count := 0

	func _log_error(
		_function: String,
		_file: String,
		_line: int,
		_code: String,
		_rationale: String,
		_editor_notify: bool,
		error_type: int,
		_script_backtraces: Array[ScriptBacktrace]
	) -> void:
		if error_type == ERROR_TYPE_SCRIPT:
			count += 1


func _initialize() -> void:
	OS.add_logger(_errors)
	_run.call_deferred()


## Script errors count as failures; exits 1 on any.
func _finish(passed: String) -> void:
	if _errors.count:
		failures += _errors.count
		printerr("%d script errors" % _errors.count)
	print("%d failed" % failures if failures else passed)
	quit(1 if failures else 0)


func check(ok: bool, what: String) -> void:
	if not ok:
		failures += 1
		printerr("FAIL %s: %s" % [_current, what])


func _test(test_name: String) -> void:
	_current = test_name
	print("- " + test_name)


func _run() -> void:
	var path := ProjectSettings.globalize_path("res://").path_join("../contract.json").simplify_path()
	var contract_text := FileAccess.get_file_as_string(path)
	_contract = JSON.parse_string(contract_text)
	# Only cleanDetail inputs need the equivalent SOH character: Godot replaces JSON NUL.
	var raw_details := RegEx.create_from_string(r'"cleanDetail"\s*:\s*(\[[\s\S]*?\])').search(contract_text)
	if raw_details != null:
		var inputs := RegEx.create_from_string(r'"input"\s*:\s*("(?:\\.|[^"\\])*")').search_all(
			raw_details.get_string(1)
		)
		for i in inputs.size():
			_contract.cleanDetail[i].input = JSON.parse_string(inputs[i].get_string(1).replace("\\u0000", "\\u0001"))
	_test("the constants are the contract's")
	_constants()
	_test("it tells a program's browser from a player's as the TS SDK does")
	_automated()
	_test("without an endpoint a game waiting for its config goes on")
	_no_endpoint()
	_test("it judges every event as the TS SDK does")
	_problems()
	_test("event fields are validated, copied and serialized")
	_fields()
	_test("detail preserves stack lines and is bounded")
	_detail()
	if "--contract-only" in OS.get_cmdline_user_args():
		_finish("all passed (contract only)")
		return
	_test("it names where a web player came from as the TS SDK does")
	await _source()
	_test("it picks the variant the TS SDK picks")
	_assign()
	_test("it splits a queue into the batches the TS SDK sends")
	_batches()
	_test("it trims the saved queue as the TS SDK does")
	_overflow()
	_test("it builds the config and event queries the TS SDK builds")
	_queries()
	_test("the config request says who is asking and events carry the key in the URL")
	await _query_requests()
	_test("every kind of event is sent in one batch with where it ran")
	await _sends()
	_test("every event carries its number within the session, which starts again with a new session")
	await _counter()
	_test("an event the server would refuse is dropped before it is queued")
	await _drops()
	_test("offline or busy keeps the queue for the next launch, and a refusal drops it")
	await _retries()
	_test("the queue keeps the newest 500 and sends 100 at a time")
	await _limits()
	_test("a heavy queue goes in batches within the byte budget, and the saved queue keeps within its own")
	await _byte_limits()
	_test("a beacon leaves its events queued until a normal send confirms them")
	await _beacon_keeps()
	_test("opting out stops everything and is remembered")
	await _opt_out()
	_test("a player who opted out causes no request at start, and opting back in downloads the config")
	await _opted_out_start()
	_test("opting out holds when it can't be written down")
	await _opt_out_unwritable()
	_test("a damaged event in the saved queue stops neither the game nor the events beside it")
	await _damaged_queue()
	_test("a build with a new key takes over what the game saved under its old ones")
	await _previous_keys()
	_test("remote config values, variants and signals")
	await _config()
	_test("going to the background ends the session with its frame rate")
	await _sessions()
	_test("after each failed send the timer waits longer, up to 5 minutes")
	await _slow_retries()
	_test("playable sends boot once per session; memory is sent and sampled")
	await _boot_and_memory()
	_test("every call in the API table")
	await ApiTest.new().run(self)
	_finish("all passed")


# --- helpers


func _dir() -> String:
	return "user://test-%d" % Time.get_ticks_usec()


## A started SDK talking to `fake`, once its config download and first send are done.
func _open(fake: Node, dir: String) -> Node:
	var sdk: Node = SDK.new()
	root.add_child(sdk)
	sdk.start({key = "pk_test", version = "1.2.3", endpoint = fake.endpoint + "//", dir = dir, flush_interval = 3600})
	check(sdk._endpoint == fake.endpoint, "every trailing slash of the endpoint is dropped")
	await _settle(sdk)
	return sdk


func _settle(sdk: Node) -> void:
	while not sdk.config_loaded or sdk._sending:
		await process_frame


func _fake() -> Node:
	var fake: Node = Fake.new()
	root.add_child(fake)
	return fake


func _kinds(sdk: Node) -> Array:
	return sdk._queue.map(func(e): return e.type)


# --- the contract


func _automated() -> void:
	check(SDK.AUTOMATED == "(?i)" + _contract.automated.pattern, "the pattern")
	check(_contract.automated.cases.size() >= 6, "cases")
	for c in _contract.automated.cases:
		check(SDK.is_automated(c.input) == c.expect, c.input)


func _source() -> void:
	check(_contract.source.size() >= 8, "cases")
	for c in _contract.source:
		check(SDK.source_of(c.campaign, c.referrer, c.host) == c.expect, str(c))
	var fake := _fake()
	var sdk := await _open(fake, _dir())
	check(not fake.posts[0].has("source"), "an installed game has no site it came from")
	sdk._source = "itch.io"
	sdk.design("x")
	await sdk.flush()
	check(fake.posts[-1].source == "itch.io", "sent with the batch")
	sdk.queue_free()
	fake.queue_free()


func _no_endpoint() -> void:
	var sdk: Node = SDK.new()
	check(not sdk.start({key = "pk_test", version = "1.2.3"}), "start says it is off")
	check(sdk.config_loaded, "no config is coming")
	check(sdk.config("speed", 1.5) == 1.5, "the fallback")
	sdk.free()


func _constants() -> void:
	var c := _contract
	check(c.paths.events == SDK.EVENTS_PATH and c.paths.config == SDK.CONFIG_PATH, "paths")
	check(c.maxEvents == SDK.MAX_EVENTS and c.maxQueue == SDK.MAX_QUEUE, "limits")
	check(c.maxBatchBytes == SDK.MAX_BATCH_BYTES and c.maxQueueBytes == SDK.MAX_QUEUE_BYTES, "byte budgets")
	check(c.maxMessage == SDK.MAX_MESSAGE, "message length")
	check(c.maxDetail == SDK.MAX_DETAIL, "detail length")
	check(c.maxFields == SDK.MAX_FIELDS, "field limit")
	check(c.maxFieldText == SDK.MAX_FIELD_TEXT, "field text limit")
	check(c.flushIntervalMs == SDK.FLUSH_INTERVAL_MS, "flush interval")
	check(c.newSessionAfterMs == SDK.NEW_SESSION_AFTER_MS, "session timeout")
	check(c.retryMaxMs == SDK.RETRY_MAX_MS and c.retryTicks.size() >= 10, "the longest wait")
	for r in c.retryTicks:
		check(SDK.retry_ticks(r.failures, r.intervalMs) == r.expect, str(r))
	check(c.eventTypes == SDK.EVENT_TYPES and c.named == SDK.NAMED, "event types")
	check(c.status == SDK.STATUS, "statuses")
	check(c.storage == SDK.STORAGE, "storage names")
	check(not c.has("seqStart") and not c.storage.has("seq"), "no per-install counter")
	check(c.seqRule == "0 at the start of a session, +1 per event", "the n rule")
	check(c.platforms.has(SDK.detect_platform()), "the platform is one of the contract's")
	check(c.runtimes.has("app") and c.runtimes.has("browser"), "runtimes")
	check(c.perf.boot == SDK.PERF_BOOT and c.perf.memory == SDK.PERF_MEMORY, "perf names")
	_sdk_id()


func _sdk_id() -> void:
	var cfg := ConfigFile.new()
	check(cfg.load("res://addons/maywind/plugin.cfg") == OK, "plugin.cfg loads")
	check(cfg.get_value("plugin", "version", "") == SDK.SDK_VERSION, "SDK_VERSION is plugin.cfg's version")
	var pattern := RegEx.create_from_string(_contract.sdkId.pattern)
	check(not _contract.sdkId.cases.is_empty(), "sdk id cases")
	for x: Dictionary in _contract.sdkId.cases:
		check((pattern.search(x.input) != null) == x.expect, "sdk id case %s" % x.input)
	check(pattern.search("godot/" + SDK.SDK_VERSION) != null, "the addon's id matches SDK_ID")


func _problems() -> void:
	var cases: Array = _contract.problem
	check(cases.size() >= 30, "a case per rule")
	var sdk: Node = SDK.new()
	for c in cases:
		var got: String = sdk.problem(c.event)
		check(got == (c.expect if c.expect != null else ""), "%s: %s" % [c.event, got])
	# What JSON can't carry.
	for v in [NAN, INF, -INF]:
		check(sdk.problem({type = "design", name = "x", value = v}) == "bad value", "not a finite number")
	check(sdk.problem({type = "error", name = "﻿ "}) == "bad error message", "blank")
	sdk.free()


func _assign() -> void:
	for c in _contract.assign:
		var got = SDK.variant_for(c.install, c.experiment)
		check(got != null and got.name == c.expect, str(c))


func _batches() -> void:
	for c in _contract.batches:
		var queue := []
		for run in c.queue:
			for i in int(run[2]):
				queue.append({s = run[0], v = run[1], bytes = int(run[3])})
		var sizes := []
		while not queue.is_empty():
			var n := SDK.leading_run(queue, int(c.overhead))
			sizes.append(n)
			queue = queue.slice(n)
		check(sizes == c.expect.map(func(x): return int(x)), "%s: %s" % [c.queue, sizes])


func _overflow() -> void:
	check(_contract.queueOverflow.size() >= 5, "cases")
	for c in _contract.queueOverflow:
		var bytes := []
		for run in c.queue:
			for i in int(run[0]):
				bytes.append(int(run[1]))
		check(SDK.queue_overflow(bytes) == int(c.expect), "%s" % [c.queue])


func _queries() -> void:
	check(int(_contract.legacyBodyBytes) == 65536, "legacy body cap")
	check(not _contract.configQuery.is_empty(), "config query cases")
	for c in _contract.configQuery:
		var got := SDK.config_query(c.key, c.install, c.platform, c.runtime, c.version)
		check(got == c.expect, "%s: %s" % [c.expect, got])
	check(not _contract.eventQuery.is_empty(), "event query cases")
	for c in _contract.eventQuery:
		check(SDK.event_query(c.key) == c.expect, c.expect)


# --- behaviour


func _query_requests() -> void:
	var fake := _fake()
	var sdk := await _open(fake, _dir())
	await sdk.flush()
	var want := SDK.config_query("pk_test", sdk._install, SDK.detect_platform(), "app", "1.2.3")
	check("/v1/c?" + want in fake.targets, "config asks with %s: %s" % [want, fake.targets])
	check("/v1/e?k=pk_test" in fake.targets, "events carry the key: %s" % [fake.targets])
	check(fake.targets.all(func(t): return t.begins_with("/v1/c?") or t.begins_with("/v1/e?k=pk_test")), "all of them")
	sdk.free()


func _sends() -> void:
	var fake := _fake()
	var dir := _dir()
	var sdk := await _open(fake, dir)
	sdk.progress("level-1", "complete", 120)
	sdk.design("shop:open")
	await sdk.flush()
	var posts: Array = fake.posts
	check(posts.size() == 2, "one batch for the startup's session_start, one for the rest: %d" % posts.size())
	var b: Dictionary = posts[-1]
	check(b.key == "pk_test" and b.version == "1.2.3", "key and version")
	check(b.platform == SDK.detect_platform() and b.runtime == "app", "where it ran")
	check(b.sdk == "godot/" + SDK.SDK_VERSION, "the batch says which SDK sent it: %s" % b.get("sdk"))
	check(RegEx.create_from_string(_contract.sdkId.pattern).search(b.sdk) != null, "the id matches SDK_ID")
	check(b.install.length() == 32 and b.install == FileAccess.get_file_as_string(dir.path_join("mw_id")), "install")
	check(fake.sent == ["session_start:", "progress:level-1", "design:shop:open"], str(fake.sent))
	check(not b.events[1].has("s") and not b.events[1].has("v"), "the queue's own fields stay home")
	check(sdk._queue.is_empty(), "nothing left")
	check(FileAccess.get_file_as_string(dir.path_join("mw_q")) == "[]", "the saved queue is empty")
	sdk.queue_free()
	fake.queue_free()


func _ns(sdk: Node) -> Array:
	return sdk._queue.map(func(e): return int(e.n))


func _counter() -> void:
	var fake := _fake()
	fake.status = 503
	var dir := _dir()
	var sdk := await _open(fake, dir)
	sdk.design("a")
	sdk.design("b")
	check(_ns(sdk) == [0, 1, 2], "n starts at 0 and grows by 1: %s" % [_ns(sdk)])
	await sdk.flush()
	sdk._save()
	sdk.queue_free()
	check(not FileAccess.file_exists(dir.path_join("mw_n")), "no counter is kept between launches")
	var again := await _open(fake, dir)  # a restart: the queue is kept, the session is new and counts from 0
	again.design("c")
	check(_ns(again) == [0, 1, 2, 0, 1], "the queue keeps its numbers: %s" % [_ns(again)])
	for body in fake.bodies:
		check(RegEx.create_from_string('"n":\\d+[,}]').search(body) != null, "whole n on the wire: " + body)
	again.queue_free()
	fake.queue_free()


func _drops() -> void:
	var fake := _fake()
	fake.status = 503
	var sdk := await _open(fake, _dir())
	sdk.earn("coins", 0, "level_reward")
	sdk.design("bad name!")
	sdk.ad("level_end", "skip")
	check(_kinds(sdk) == ["session_start"], str(_kinds(sdk)))
	sdk.queue_free()
	fake.queue_free()


func _retries() -> void:
	var fake := _fake()
	var dir := _dir()
	fake.status = 503
	var sdk := await _open(fake, dir)
	sdk.design("kept")
	await sdk.flush()
	sdk._save()
	check(_kinds(sdk).size() == 2, "kept after a 503")
	sdk.queue_free()

	fake.status = 204
	var again := await _open(fake, dir)  # the next launch: it sends at start
	check(again._queue.is_empty(), "sent at the next launch")
	var last: Array = fake.bodies.slice(-2)
	check(last.size() == 2 and last[0] != last[1], "one batch per session")
	for body in last:  # Read back from disk, the times are floats; they must still go as whole milliseconds.
		check(RegEx.create_from_string('"ts":\\d+[,}]').search(body) != null, "whole ms: " + body)
	fake.status = 400
	again.design("refused")
	await again.flush()
	check(again._queue.is_empty(), "a 4xx is final")
	check(again._warned, "warned once")
	again.queue_free()

	var nowhere: Node = SDK.new()
	root.add_child(nowhere)
	nowhere.start(
		{key = "pk_test", version = "1", endpoint = "http://127.0.0.1:9", dir = _dir(), flush_interval = 3600}
	)
	await _settle(nowhere)
	check(_kinds(nowhere) == ["session_start"], "offline: kept")
	nowhere.queue_free()
	fake.queue_free()


func _limits() -> void:
	var fake := _fake()
	var sdk := await _open(fake, _dir())
	for i in SDK.MAX_QUEUE + 10:
		sdk.design("e%d" % i)
	check(sdk._queue.size() == SDK.MAX_QUEUE, "500 kept")
	check(sdk._queue[0].name == "e10", "the oldest went first")
	var before: int = fake.bodies.size()
	await sdk.flush()
	var sizes: Array = fake.posts.slice(before).map(func(p): return p.events.size())
	check(sizes == [100, 100, 100, 100, 100], str(sizes))
	sdk.queue_free()
	fake.queue_free()


func _byte_limits() -> void:
	var fake := _fake()
	var sdk := await _open(fake, _dir())
	for i in 100:
		sdk.error("boom %d" % i, "error", {}, "d".repeat(4000))
	var before: int = fake.bodies.size()
	await sdk.flush()
	var bodies: Array = fake.bodies.slice(before)
	check(bodies.size() > 2, "%d batches" % bodies.size())
	var sent := 0
	for body in bodies:
		check(body.to_utf8_buffer().size() <= SDK.MAX_BATCH_BYTES, "a batch within the budget")
		sent += JSON.parse_string(body).events.size()
	check(sent == 100 and sdk._queue.is_empty(), "all sent: %d" % sent)
	fake.status = 503
	for i in 300:
		sdk.error("boom %d" % i, "error", {}, "d".repeat(4000))
	sdk._save()
	var text := FileAccess.get_file_as_string(sdk._dir.path_join("mw_q"))
	check(text.to_utf8_buffer().size() <= SDK.MAX_QUEUE_BYTES, "saved within the budget")
	check(sdk._queue.size() < 300 and sdk._queue.size() > 200, "%d kept" % sdk._queue.size())
	check(sdk._queue[-1].name == "boom 299", "the newest stay")
	sdk.queue_free()
	fake.queue_free()


func _beacon_keeps() -> void:
	var fake := _fake()
	var sdk := await _open(fake, _dir())
	sdk.design("last-words")
	sdk._beacon()  # off the web the browser call does nothing: like a beacon the browser refused
	check(sdk._queue.any(func(e): return e.get("name") == "last-words"), "still queued")
	var saved: Array = JSON.parse_string(FileAccess.get_file_as_string(sdk._dir.path_join("mw_q")))
	check(saved.any(func(e): return e.get("name") == "last-words"), "still saved")
	await sdk.flush()
	check(sdk._queue.is_empty() and "design:last-words" in fake.sent, "sent by the next flush")
	# An event saved before event numbers existed has no n, so the Worker can't tell a resent copy from it: a beacon
	# leaves it to the normal flush, which removes it once it is sent.
	sdk._queue.append({type = "design", name = "unnumbered", ts = sdk._now(), s = sdk._session, v = "1.2.3"})
	sdk.design("numbered")
	var beaconed := "\n".join(sdk._beacon_bodies())
	check(beaconed.contains("numbered") and not beaconed.contains("unnumbered"), "no unnumbered event: " + beaconed)
	await sdk.flush()
	check(fake.sent.count("design:unnumbered") == 1, "sent once, by the flush")
	sdk.queue_free()
	fake.queue_free()


func _opt_out() -> void:
	var fake := _fake()
	var dir := _dir()
	var sdk := await _open(fake, dir)
	var before: int = fake.bodies.size()
	sdk.opt_out(true)
	sdk.design("ignored")
	await sdk.flush()
	check(fake.bodies.size() == before, "nothing sent")
	check(not FileAccess.file_exists(dir.path_join("mw_q")), "the saved queue is gone")
	sdk.queue_free()
	var again: Node = SDK.new()
	root.add_child(again)
	again.start({key = "pk_test", version = "1", endpoint = fake.endpoint, dir = dir, flush_interval = 3600})
	check(again.is_opted_out() and _kinds(again).is_empty(), "remembered, and no session")
	again.opt_out(false)
	check(_kinds(again) == ["session_start"], "back on")
	await _settle(again)
	again.queue_free()
	fake.queue_free()


func _opted_out_start() -> void:
	var fake := _fake()
	var dir := _dir()
	var sdk := await _open(fake, dir)
	sdk.opt_out(true)
	sdk._write("mw_cfg", '{"v":1,"values":{"speed":2},"experiments":[]}')
	sdk.queue_free()
	fake.targets.clear()
	var again := await _open(fake, dir)  # returns once the config counts as loaded
	again.design("ignored")
	again._hidden()
	again._beacon()
	await again.flush()
	await _frames(10)
	check(fake.targets.is_empty(), "no request at all: %s" % [fake.targets])
	check(again.config("speed", 1) == 2, "the cached config applies")
	again.opt_out(false)
	for i in 300:  # a limit, so a download that never comes fails the check below
		if again.config("speed", 1) == 1 and not again._sending:
			break
		await process_frame
	check(again.config("speed", 1) == 1, "the fresh config: it has no values")
	check(fake.sent.slice(-1) == ["session_start:"], "sending goes on: %s" % [fake.sent])
	again.opt_out(true)
	again.opt_out(false)
	await _frames(10)
	var downloads: Array = fake.targets.filter(func(t): return t.begins_with("/v1/c"))
	check(downloads.size() == 1, "downloaded once a launch: %s" % [downloads])
	again.queue_free()
	fake.queue_free()


func _opt_out_unwritable() -> void:
	var fake := _fake()
	var dir := _dir()
	var sdk := await _open(fake, dir)
	DirAccess.make_dir_absolute(dir.path_join("mw_off"))  # a folder in its place: the write fails
	fake.targets.clear()
	sdk.opt_out(true)
	sdk.design("ignored")
	await sdk._load_config_then_flush()
	await _frames(10)
	check(sdk.is_opted_out(), "still opted out")
	check(fake.targets.is_empty(), "no request at all: %s" % [fake.targets])
	sdk.queue_free()
	fake.queue_free()


func _damaged_queue() -> void:
	var fake := _fake()
	var dir := _dir()
	DirAccess.make_dir_recursive_absolute(dir)
	var good := {
		type = "design", name = "good", n = 0, ts = int(Time.get_unix_time_from_system() * 1000), s = "a", v = "1"
	}
	var bad := good.duplicate()
	bad.name = "not a name"
	var file := FileAccess.open(dir.path_join("mw_q"), FileAccess.WRITE)
	file.store_string(JSON.stringify([null, 1, {}, {type = "design", name = "no-time"}, bad, good]))
	file.close()
	var sdk: Node = SDK.new()
	root.add_child(sdk)
	sdk.start({key = "pk_test", version = "1", endpoint = fake.endpoint, dir = dir, flush_interval = 3600})
	for i in 300:  # a limit, so a send that never ends fails the check below
		if sdk.config_loaded and not sdk._sending:
			break
		await process_frame
	check(fake.sent == ["design:good", "session_start:"], "the good one and the new session: %s" % [fake.sent])
	sdk.queue_free()
	fake.queue_free()


func _frames(n: int) -> void:
	for i in n:
		await process_frame


func _previous_keys() -> void:
	var fake := _fake()
	var tag := str(Time.get_ticks_usec())
	var root_dir := "user://maywind/"
	var start := func(key: String, previous: Array) -> Node:
		var sdk: Node = SDK.new()
		root.add_child(sdk)
		sdk.start({key = key, version = "1", endpoint = fake.endpoint, previous_keys = previous, flush_interval = 3600})
		return sdk
	var before: Node = start.call("pk_old" + tag, [])
	await _settle(before)
	before.opt_out(true)
	var install: String = before.install_id()
	before.queue_free()
	# "" and a key without a usable character name no folder of their own: they must not move the others'.
	var after: Node = start.call("pk_new" + tag, ["", "/", "pk_never_played", "pk_old" + tag])
	await _settle(after)
	check(after.install_id() == install, "the same install")
	check(after.is_opted_out(), "still opted out")
	check(not DirAccess.dir_exists_absolute(root_dir + "pk_old" + tag), "moved, not copied")
	check(DirAccess.dir_exists_absolute(root_dir + "pk_new" + tag), "to the new key's folder")
	after.queue_free()
	# What the new key already has wins.
	DirAccess.make_dir_recursive_absolute(root_dir + "pk_old" + tag)
	var own: String = SDK._own_dir("pk_new" + tag, ["pk_old" + tag])
	check(own == root_dir + "pk_new" + tag, "its own folder: %s" % own)
	check(DirAccess.dir_exists_absolute(root_dir + "pk_old" + tag), "the old one is left alone")
	for key in ["pk_old", "pk_new"]:
		for file in DirAccess.get_files_at(root_dir + key + tag):
			DirAccess.remove_absolute(root_dir + key + tag + "/" + file)
		DirAccess.remove_absolute(root_dir + key + tag)
	fake.queue_free()


## After each failed send the timer waits longer, and a send that works ends the waiting.
func _slow_retries() -> void:
	var fake := _fake()
	fake.status = 503
	var sdk := await _open(fake, _dir())
	sdk._timer.wait_time = 10.0
	var tried := []
	for tick in range(1, 31):
		var before: int = fake.bodies.size()
		await sdk._tick()
		if fake.bodies.size() > before:
			tried.append(tick)
	check(tried == [2, 6, 14, 30], str(tried))
	fake.status = 204
	await sdk.flush()
	check(sdk._queue.is_empty(), "asked to send now, it does")
	sdk.design("next")
	await sdk._tick()
	check(sdk._queue.is_empty(), "sent at the next tick again")
	sdk.queue_free()
	fake.queue_free()


func _config() -> void:
	var fake := _fake()
	var dir := _dir()
	fake.config_text = (
		'{"v":3,"values":{"speed":2.5,"title":"Hi","lives":3},"experiments":[{"id":"level6","variants":['
		+ '{"name":"control","weight":0,"values":{}},{"name":"easier","weight":1,"values":{"speed":1.5}}]}]}'
	)
	var sdk := await _open(fake, dir)
	check(sdk.config("speed", 1.0) == 1.5, "the variant's values win")
	check(sdk.config("title", "") == "Hi", "a string")
	check(sdk.config("lives", 1) == 3 and typeof(sdk.config("lives", 1)) == TYPE_INT, "a whole number as an int")
	check(sdk.config("speed", 1) == 1, "1.5 is not an int")
	check(sdk.config("title", false) == false, "a string is not a bool")
	check(sdk.variant("level6") == "easier", "the variant")
	check(fake.posts[0].ab == {"level6": "easier"}, "the variant is reported")
	sdk.design("later")
	await sdk.flush()
	check(not fake.posts[-1].has("ab"), "once")
	sdk.queue_free()

	fake.config_text = "not json"
	var again := await _open(fake, dir)
	check(again.config("speed", 1.0) == 1.5, "offline at the next launch: the cached copy")
	again.queue_free()
	fake.queue_free()


func _sessions() -> void:
	var fake := _fake()
	fake.status = 503
	var sdk := await _open(fake, _dir())
	sdk._frames = {"n": 90, "slow": 30, "ms": 3960.0}
	sdk._hidden()
	sdk._hidden()  # twice is once
	var q: Array = sdk._queue
	check(q.size() == 4, str(_kinds(sdk)))
	check(q[1].name == "fps" and is_equal_approx(q[1].value, 22.727), "90 frames in 3960 ms: %s" % q[1].value)
	check(q[2].name == "slow_frames" and is_equal_approx(q[2].value, 33.333), "a third slow: %s" % q[2].value)
	check(q[3].type == "session_end", "the session's end")
	var session: String = sdk._session
	sdk._shown()
	check(sdk._session == session, "back within 5 minutes: the same session")
	sdk._hidden()
	sdk._paused_at -= SDK.NEW_SESSION_AFTER_MS + 1
	sdk._shown()
	check(sdk._session != session and _kinds(sdk)[-1] == "session_start", "a new session after a long break")
	sdk.queue_free()

	# Coming back after a long break downloads the config again; config_ready is for the start alone.
	fake.status = 204
	var back := await _open(fake, _dir())
	var asked := func(): return fake.targets.filter(func(t): return t.begins_with("/v1/c")).size()
	var before: int = asked.call()
	var readies := [0]
	back.config_ready.connect(func(): readies[0] += 1)
	fake.config_text = '{"v":1,"values":{"speed":2},"experiments":[]}'
	back._hidden()
	back._shown()
	await back.flush()
	check(asked.call() == before, "not after a short break")
	back._hidden()
	back._paused_at -= SDK.NEW_SESSION_AFTER_MS + 1
	back._shown()
	await back.config_changed
	check(back.config("speed", 1) == 2 and asked.call() == before + 1, "the new config")
	for i in 300:  # its send follows the download by itself
		if back._queue.is_empty():
			break
		await process_frame
	check(readies[0] == 0, "a game that starts at config_ready isn't started twice")
	check(fake.sent[-1] == "session_start:", "the new session is sent")
	back.queue_free()
	fake.queue_free()


func _perf(sdk: Node, perf_name: String) -> Array:
	var out := []
	for e in sdk._queue:
		if e.type == "perf" and e.name == perf_name:
			out.append(e.value)
	return out


func _boot_and_memory() -> void:
	var fake := _fake()
	fake.status = 503
	var sdk := await _open(fake, _dir())
	var start: int = sdk._boot_start
	sdk._playable_at(start + 2345)
	sdk._playable_at(start + 9000)  # the second call in a session does nothing
	check(_perf(sdk, "boot") == [2345.0], "boot once: %s" % [_perf(sdk, "boot")])
	check(sdk.problem(sdk._queue[-1]) == "", "the Worker would accept it")

	var timed := await _open(fake, _dir())
	timed._boot_start -= 5000  # this session started five seconds ago
	timed.playable()
	var first: float = _perf(timed, "boot")[0]
	check(first >= 5000.0, "boot measured from the start: %s" % [first])
	timed._hidden()
	timed._paused_at -= SDK.NEW_SESSION_AFTER_MS + 1
	timed._shown()  # a new session starts here, through the real path
	timed.playable()
	var boots: Array = _perf(timed, "boot")
	check(boots.size() == 2, "boot again in a new session: %s" % [boots])
	check(boots[1] < first and boots[1] < 5000.0, "measured from the resume: %s vs %s" % [boots[1], first])
	timed.queue_free()

	sdk.memory(412.349)
	check(_perf(sdk, "memory_mb") == [412.3], "memory rounded to one decimal: %s" % [_perf(sdk, "memory_mb")])

	var fresh := await _open(fake, _dir())
	var t0: int = fresh._boot_start
	fresh._sample_memory(t0 + 59000, 100 * 1048576)
	check(_perf(fresh, "memory_mb").is_empty(), "not sampled before 60 seconds")
	fresh._sample_memory(t0 + 60000, 100 * 1048576)
	fresh._sample_memory(t0 + 119000, 200 * 1048576)
	check(_perf(fresh, "memory_mb") == [100.0], "sampled once per 60 seconds: %s" % [_perf(fresh, "memory_mb")])
	fresh._hidden()
	fresh._sample_memory(t0 + 300000, 300 * 1048576)
	check(_perf(fresh, "memory_mb") == [100.0], "paused: no sample")
	fresh._shown()
	fresh._sample_memory(t0 + 300000, 300 * 1048576)
	check(_perf(fresh, "memory_mb") == [100.0, 300.0], "sampled again once back")

	fresh._sample_memory(t0 + 600000, 0)
	check(_perf(fresh, "memory_mb") == [100.0, 300.0], "a reading of 0 is not sent")

	check(fresh._memory, "automatic sampling is on by default")
	var off: Node = SDK.new()
	root.add_child(off)
	off.start(
		{key = "pk_off", version = "1", endpoint = fake.endpoint, dir = _dir(), flush_interval = 3600, memory = false}
	)
	check(not off._memory, "memory = false turns automatic sampling off")
	off._sample_memory(off._boot_start + 600000, 100 * 1048576)
	check(_perf(off, "memory_mb").is_empty(), "off: nothing is queued")
	for node in [off, fresh, sdk, fake]:
		node.queue_free()


func _fields() -> void:
	var sdk: Node = SDK.new()
	# Exercise queueing and disk/batch serialization without a listener.
	sdk._started = true
	sdk._dir = ProjectSettings.globalize_path("res://.godot/fields-%d" % Time.get_ticks_usec())
	DirAccess.make_dir_recursive_absolute(sdk._dir)
	var fields := {
		hero = "ma\u0001ge" + "x".repeat(200),
		controls = "\u0001".repeat(150) + "abc",
		ranges = "\u0002\u001f\u007f\u009f\u2028\u2029abc",
		lvl = 3,
		boss = true,
		flag = false,
		ratio = 1.5,
		named = StringName("mage"),
		long_named = StringName("y".repeat(200))
	}
	sdk.design("pick", null, fields)
	fields.hero = "changed"
	sdk.design("legacy")
	var boundary := {}
	for i in int(_contract.maxFields):
		boundary["k%d" % i] = i
	sdk.design("boundary", null, boundary)
	boundary.extra = true
	sdk.design("refused", null, boundary)
	for key in ["", "bad key", "x".repeat(65), "é", 42]:
		sdk.design("refused", null, {key: 1})
	for value in [NAN, INF, -INF, null, [], {}, Vector2.ZERO]:
		check(sdk.problem({type = "design", name = "x", fields = {k = value}}) == "bad field value", str(value))
		sdk.design("refused", null, {k = value})
	sdk.design("empty", null, {})
	check(sdk._queue.size() == 4, "invalid fields drop the whole event")
	sdk._save()
	var saved: Array = JSON.parse_string(FileAccess.get_file_as_string(sdk._dir.path_join("mw_q")))
	check(
		saved[0].fields.hero == ("ma ge" + "x".repeat(200)).substr(0, int(_contract.maxFieldText)),
		"copied and truncated before saving"
	)
	check(saved[0].fields.controls == " abc", "control runs cleaned before cutting: " + str(saved[0].fields.controls))
	check(saved[0].fields.ranges == " abc", "all control ranges cleaned: " + str(saved[0].fields.ranges))
	check(sdk._queue[0].fields.hero == saved[0].fields.hero, "truncated before queueing")
	check(
		saved[0].fields.named == "mage" and saved[0].fields.long_named == "y".repeat(int(_contract.maxFieldText)),
		"StringName values sent as bounded strings"
	)
	check(typeof(sdk._queue[0].fields.named) == TYPE_STRING, "StringName queued as a string")
	var batch: Dictionary = JSON.parse_string(sdk._next_batch(sdk._queue).body)
	check(batch.events[0].fields == saved[0].fields, "fields serialize as a JSON object")
	check(batch.events[0].fields.lvl == 3 and batch.events[0].fields.boss == true, "primitive values")
	check(batch.events[0].fields.flag == false and batch.events[0].fields.ratio == 1.5, "false and floats")
	check(not batch.events[1].has("fields"), "legacy call still works")
	check(not batch.events[3].has("fields"), "empty fields are omitted")
	check(batch.events[2].fields.size() == int(_contract.maxFields), "boundary accepted and copied")
	sdk.free()


func _detail() -> void:
	for c in _contract.cleanMessage:
		check(SDK.clean_message(c.input) == c.expect, "message contract cleaning")
	for c in _contract.cleanDetail:
		check(
			SDK.clean_detail(c.input) == c.expect,
			"contract cleaning: %s => %s, expected %s" % [c.input, SDK.clean_detail(c.input), c.expect]
		)
		# A message turns line breaks and tabs into spaces before redaction, where a name may hold spaces: those
		# cases differ from detail by design, and the message cases above cover them.
		var control := RegEx.create_from_string("[\\x00-\\x1f]").search(c.input) != null
		if (
			c.input.length() < 300
			and not control
			and (c.input.contains("://") or c.input.contains("Users") or c.input.contains("/home/"))
		):
			var message_sdk: Node = SDK.new()
			message_sdk._started = true
			message_sdk._dir = _dir()
			message_sdk.error(c.input)
			check(
				message_sdk._queue[0].name == c.expect.replace("\n", " "),
				"message privacy: %s => %s" % [c.input, message_sdk._queue[0].name]
			)
			message_sdk.free()
	check(
		SDK.clean_detail("https://game.test/?" + "a".repeat(8000) + " tail") == "",
		"detail input is cut before redaction"
	)
	check(
		SDK.clean_message("https://game.test/?" + "a".repeat(600) + " tail") == "Message too long to keep",
		"partial message token dropped"
	)
	var letters := "a".repeat(4000000)
	var start := Time.get_ticks_usec()
	check(SDK.clean_detail(letters) == "", "long detail token is dropped")
	check(SDK.clean_message(letters) == "Message too long to keep", "long message token becomes a stand-in")
	check(Time.get_ticks_usec() - start < 50000, "long error cleaning takes under 50 ms")
	check(SDK.clean_detail("😀" + "á".repeat(3000)).length() == int(_contract.maxDetail), "scalar limit")
	var sdk: Node = SDK.new()
	sdk._started = true
	sdk._dir = ProjectSettings.globalize_path("res://.godot/detail-%d" % Time.get_ticks_usec())
	DirAccess.make_dir_recursive_absolute(sdk._dir)
	sdk.error("crash", "critical", {hero = "mage"}, "one\r\n\tstack\u0001\u0002")
	sdk.error("empty", "error", {}, "")
	sdk.error("absent")
	sdk.error("cleaned away", "error", {}, "x".repeat(2 * int(_contract.maxDetail) + 1))
	var saved: Array = JSON.parse_string(FileAccess.get_file_as_string(sdk._dir.path_join("mw_q")))
	check(saved[0].detail == "one\n\tstack  " and saved[0].fields.hero == "mage", "saved clean detail and fields")
	check(not saved[1].has("detail") and not saved[2].has("detail"), "omit empty and absent")
	check(not saved[3].has("detail"), "omit detail that cleaning empties")
	var batch: Dictionary = JSON.parse_string(sdk._next_batch(sdk._queue).body)
	check(batch.events[0].detail == saved[0].detail, "detail on wire")
	sdk.free()
