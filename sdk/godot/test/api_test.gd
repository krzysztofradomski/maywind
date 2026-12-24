## Every call in the API table of sdk/contract.json. test/unit/contract.test.ts checks this file names each of them.
extends RefCounted


func run(t) -> void:
	var maywind = t.SDK.new()
	t.root.add_child(maywind)
	# Calls before start do nothing.
	maywind.design("too_early")
	t.check(maywind.config("speed", 1.0) == 1.0, "a fallback before start")
	t.check(maywind.install_id() == "", "no install id before start")
	t.check(not maywind.start({key = "", version = "1", endpoint = "http://127.0.0.1:9"}), "start needs a key")
	for none in [{}, {endpoint = ""}, {endpoint = null}]:
		none.merge({key = "pk_api", version = "1"})
		t.check(not maywind.start(none), "start needs an endpoint")
	var dir := "user://api-%d" % Time.get_ticks_usec()
	# Nothing listens there: everything stays queued.
	var options := {
		key = "pk_api",
		version = "1.0.0",
		endpoint = "http://127.0.0.1:9",
		dir = dir,
		flush_interval = 3600,
		previous_keys = ["pk_before"]
	}
	t.check(maywind.start(options), "starts")
	t.check(maywind.start({key = "pk_other", version = "9"}), "a second start is ignored")
	if not maywind.config_loaded:
		await maywind.config_ready  # a failed download counts as done
	var changed := [0]
	maywind.config_changed.connect(func(): changed[0] += 1)
	maywind.progress("level-1", "start")
	var fields := {hero = "mage", lvl = 3, boss = true}
	maywind.progress("level-1", "complete", 980, fields)
	maywind.design("shop:open", null, fields)
	maywind.purchase("coin_pack", 1.99, "usd", "shop", fields)
	maywind.earn("coins", 50, "level_reward", fields)
	maywind.spend("coins", 20, null, fields)
	maywind.ad("level_end", "reward", "admob", 0.01, fields)
	maywind.error("Boss fight crashed", "critical", fields, "at boss()")
	for e in maywind._queue.slice(-7):
		t.check(e.fields == fields, "each event call forwards fields")
	t.check(maywind.config("missing", 7) == 7, "a missing key's fallback")
	t.check(maywind.variant("nothing_running") == null, "no variant")
	maywind.playable()
	maywind.memory(256.0)
	t.check(not maywind.is_opted_out(), "not opted out")
	maywind.opt_out(true)
	t.check(maywind.is_opted_out(), "opted out")
	var id: String = maywind.install_id()
	t.check(id.length() == 32, "the install id, while opted out too")
	t.check(id == FileAccess.get_file_as_string(dir.path_join("mw_id")).strip_edges(), "the id kept on disk")
	maywind.opt_out(false)
	await maywind.flush()
	t.check(FileAccess.file_exists(dir.path_join("mw_q")), "what couldn't be sent waits on disk")
	maywind.queue_free()
