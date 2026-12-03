## A game's whole life in a few lines, for test/e2e/native.test.ts: it sends to the Maywind at MAYWIND_ENDPOINT with
## the key MAYWIND_KEY, keeping its files in MAYWIND_DIR, and prints the variant it got.
##   godot --headless --path sdk/godot -s smoke/smoke.gd
extends SceneTree


func _initialize() -> void:
	_run.call_deferred()


func _run() -> void:
	var maywind: Node = preload("res://addons/maywind/maywind.gd").new()
	root.add_child(maywind)
	(
		maywind
		. start(
			{
				key = OS.get_environment("MAYWIND_KEY"),
				version = "2.0.0-godot",
				endpoint = OS.get_environment("MAYWIND_ENDPOINT"),
				dir = OS.get_environment("MAYWIND_DIR"),
			}
		)
	)
	if not maywind.config_loaded:
		await maywind.config_ready
	maywind.progress("level-1", "complete", 980)
	maywind.design("smoke:godot")
	maywind.purchase("coin_pack", 1.99, "USD", "shop")
	maywind.earn("coins", 50, "level_reward")
	maywind.spend("coins", 20, "powerup")
	maywind.ad("level_end", "show", "admob", 0.01)
	maywind.error("Smoke test error", "warning")
	print("variant=%s" % maywind.variant("smoke_test"))
	print("speed=%s" % maywind.config("speed", 0.0))
	# The player closes the window: the session ends. The game would quit here; the smoke test sends first.
	maywind.propagate_notification(Node.NOTIFICATION_WM_CLOSE_REQUEST)
	while maywind._sending:
		await process_frame
	await maywind.flush()
	quit()
