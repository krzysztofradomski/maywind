# Maywind for Godot

Game analytics, remote config and A/B tests for a [Maywind](https://github.com/krzysztofradomski/maywind) server you
run yourself. GDScript, for Godot 4.2 and later, on every export target: Windows, macOS, Linux, Android, iOS,
visionOS and the web. A port of the TypeScript SDK, held to its contract by its tests; what all the SDKs share is in
the repository's `sdk/README.md`.

## Install

Download [`maywind-godot.zip`](https://github.com/krzysztofradomski/maywind/releases/latest/download/maywind-godot.zip) from the newest [SDK release](https://github.com/krzysztofradomski/maywind/releases/latest) and unzip
it into your project, which puts it at `res://addons/maywind` (or copy this folder there). Then enable **Maywind** under Project → Project Settings
→ Plugins. That adds the autoload `Maywind`. Nothing native to build, so web exports work too.

C# projects reach it as a node: `GetNode("/root/Maywind").Call("design", "shop:open")`.

## Start

```gdscript
func _ready() -> void:
	Maywind.start({
		key = "pk_...",                                                    # the game's public key, from the admin
		version = ProjectSettings.get_setting("application/config/version"), # letters, digits and . _ + -
		endpoint = "https://your-maywind.example",                         # your deployment
	})
```

| Option           | Default                | What it is                                                                                                                           |
| ---------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `key`, `version` | required               | As above                                                                                                                             |
| `endpoint`       | required               | Your deployment                                                                                                                      |
| `performance`    | `true`                 | Measure frame rate                                                                                                                   |
| `dir`            | `user://maywind/<key>` | Where the queue, install id and cached config are kept                                                                               |
| `previous_keys`  | `[]`                   | For a build with a new key: the game's earlier keys, newest first, so players keep their install id and opt-out. Not used with `dir` |
| `automated`      | `false`                | Send from a web export that a program opened too: a crawler, or your own browser tests                                               |
| `flush_interval` | `10.0`                 | How often queued events are sent, in seconds                                                                                         |

SDK version: **0.1.0** (plugin.cfg's version). Every batch says `godot/0.1.0`, so the admin can tell which build of the
addon a game runs.

`start` returns `false` (and prints an error) when `key`, `version` or `endpoint` is missing. It runs once; later calls return
`true` and do nothing. Calls before `start` do nothing.

## Events

```gdscript
Maywind.progress("level-3", "start")
Maywind.progress("level-3", "complete", score)   # "start" | "complete" | "fail", and an optional number
Maywind.design("shop:open")                      # a custom event, with an optional number
Maywind.design("boss:damage", 120)
Maywind.purchase("coin_pack", 1.99, "USD", "shop") # real money: amount, ISO currency, where (optional)
Maywind.earn("coins", 50, "level_reward")        # in-game currency in, and from where (optional)
Maywind.spend("coins", 200, "powerup")           # and out, and on what (optional)
Maywind.ad("level_end", "show", "admob", 0.01)   # "show" | "click" | "reward" | "fail"; network, revenue optional
Maywind.error("Boss fight crashed", "critical")  # "info" | "warning" | "error" (default) | "critical"
```

Names are letters, digits and `_ . : / -`, up to 64 characters; an event that breaks a rule (a misspelt status
included) is dropped with a warning. Error messages are cut to 300 characters and written to disk at once.

## Event fields

Every event function accepts optional `fields: Dictionary = {}`; `error` also accepts `detail` after it:

```gdscript
Maywind.design("hero:pick", null, {hero = "mage", lvl = 3, boss = true})
Maywind.progress("level-3", "complete", 980, {hero = "mage"})
Maywind.error("Boss fight crashed", "critical", {hero = "mage"})
```

Attach up to 16 named values. Keys are Strings following the event-name rule above (1–64 characters). Values must
be a String, int, finite float or bool; null, arrays, dictionaries and other types are refused. Too many fields, an
invalid key or an invalid value drops the whole event with the usual warning. The SDK copies the dictionary when
queueing and saves it offline as a JSON object. Empty fields are omitted. The SDK replaces each run of control
characters in string values with one space, then cuts to 100 characters before queueing. The server also cleans
and cuts string values. Existing calls can omit the argument; use `null` for preceding optional arguments when
needed.

## Errors

`Maywind.error(message, severity = "error", fields = {}, detail = "")` accepts optional stack detail after fields.
Detail keeps newlines and tabs; CRLF, CR and Unicode line separators become newlines, other control characters
become individual spaces, and the result is cut to 4000 Unicode scalars. Missing or empty detail is omitted.
Errors are saved immediately. For example: `Maywind.error("Boss crashed", "critical", {}, stack_text)`.
GDScript has no hook for script errors, so this port has no automatic error capture.

Before queueing, the message and detail lose URL query strings and fragments, and home-folder names become `~`; the Worker does the same again. Errors with the same message and first frame of your own code share a fingerprint in the admin.

## Remote config and A/B tests

```gdscript
if not Maywind.config_loaded:
	await Maywind.config_ready                   # the first download finished or failed
var speed = Maywind.config("level6_wind_speed", 1.0) # the fallback if missing or another type
var lives = Maywind.config("lives", 3)           # a whole JSON number comes back as an int
Maywind.config_changed.connect(apply_settings)   # whenever values arrive or change
Maywind.variant("level6_difficulty")             # null when the experiment isn't running
```

The value must match the fallback's type: `1.5` for an `int` fallback, or text for a `bool`, gives the fallback back.
A `null` fallback takes the value as it is.

## Sending, opting out

```gdscript
await Maywind.flush()      # send now; what fails stays queued
Maywind.opt_out(true)      # stop sending and drop the queue, remembered; opt_out(false) starts again
Maywind.is_opted_out()
Maywind.install_id()       # this install's id, sent with every batch; empty before start
```

Show `install_id()` where a player can copy it, so they can ask you to erase their data: the game's Setup page in the
admin erases an install by it.

## What it does by itself

- **Lifecycle.** Losing focus or going to the background (`NOTIFICATION_APPLICATION_FOCUS_OUT`, `PAUSED`) ends the
  session, reports frame rate and sends; on a web export it hands the queue to `navigator.sendBeacon`, which sends it
  even as the page goes away (the events stay queued until the next send has them confirmed). Coming back after more than 5 minutes starts a new session and downloads the config again (`config_changed`, not `config_ready`). Closing the window saves
  the queue, which is sent at the next launch: holding the quit for a request would mean switching off
  `auto_accept_quit` behind your back. The autoload keeps working while the scene tree is paused.
- **Where players came from.** A web export keeps the link's `utm_source` or the host of the site that linked to the game
  from a player's first visit, and sends it with each batch.
- **Frame rate.** Counted from this node's `_process`, with the share of frames slower than 50 ms, and sent with the
  session's end once there are 60 frames. `performance = false` turns it off.
- **Time to playable and memory.** `Maywind.playable()` sends the milliseconds since `start` as the `boot`
  performance number, once per session (call it when the game can be played). `Maywind.memory(mb)` sends resident
  memory as `memory_mb`; call it occasionally (for example per level), not every frame. In debug builds, every 60
  seconds while the game is in front the SDK samples `OS.get_static_memory_usage()` by itself: that is Godot's own
  allocations only, and it reads 0 in release exports, so a release game should call `memory(mb)` itself. `memory =
  false` in the start options turns the sampling off.
- **Event numbers.** Each queued event gets `n`, its number within its session (0, then +1), kept when it is saved and sent again, so the Worker stores a resent batch once. The batch's `sdk` is `godot/<version>`.
- **Storage.** Files in the data folder (IndexedDB on the web): `mw_q`, `mw_id`, `mw_cfg`, `mw_off`, `mw_ab`, each
  written through a temporary file.
- **Platform.** The OS from `OS.get_name()`; on a web export, from the browser (`web_windows`, `web_macos` and the
  other feature tags), with an iPad's Safari, which says it is a Mac, counted as `ios`. The runtime is `browser` on a
  web export and `app` everywhere else.
- **Sending.** A 5xx, a 429 or no network keeps the events for the next try; a 4xx is final and warned once.

## Developing it

From the repository's root:

```sh
godot --headless --path sdk/godot -s test/run.gd     # the contract (sdk/contract.json), behaviour, the API
gdformat --check -l 120 sdk/godot && (cd sdk/godot && gdlint .)
godot --headless --path sdk/godot -s smoke/smoke.gd  # what test/e2e/native.test.ts runs against the Worker
```

`sdk/godot` is a small Godot project for the tests: `test/run.gd` checks every constant and case in
`sdk/contract.json` and runs the addon against a fake server (`test/fake.gd`); `test/api_test.gd` calls every
function the contract's API table gives Godot. GDScript has no coverage tool, so the addon's coverage isn't measured.
