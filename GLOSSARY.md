# Maywind

Game analytics, remote config and experiments that a studio runs in its own Cloudflare account. This is the language the code, the admin and the docs share.

## Language

### What is measured

**Game**:
One title a studio collects data for; everything Maywind stores belongs to exactly one game.
_Avoid_: tenant, app, title. "Project" means the same thing in storage names only.

**Install**:
One copy of a game on one device, known only by a random id. One person on two devices is two installs.
_Avoid_: user, player (as a count), device, account

**Session**:
One stretch of play by an install, from launch until the game has been in the background for five minutes.
_Avoid_: visit, run

**Measurement**:
A number the SDK takes by itself in the browser, with no call from the game: how fast it loaded, how it responded, how smoothly it ran. Timings are reported as the 75th percentile: three in four sessions were at least that fast.
_Avoid_: telemetry, vitals (as the name of the whole set), perf event

**Event**:
One thing a game reports: a session starting or ending, progress, a custom event, a purchase, currency earned or spent, an ad, an error.
_Avoid_: hit, log line

**Stage**:
A named step of a game's progression that an install starts, completes or fails.
_Avoid_: level (a game may call its stages levels; Maywind does not)

**Custom event**:
An event whose name the game chooses, with an optional number attached.
_Avoid_: design event, action

**Platform**:
The OS an install runs on: ios, android, windows, macos, linux, tvos, visionos, or other. The SDK detects it; an iPad
game installed on a Mac is macos, an iPad's Safari is ios.
_Avoid_: device, store (Steam is a store, not a platform)

**Runtime**:
How the game reached the player: browser (a web page) or app (anything installed, Electron and Capacitor included).
The SDK detects it.

**First day**:
The earliest day an install was seen. Retention and cohorts count from it.
_Avoid_: install date, signup date

### What is shown

**Metric**:
One named number about a game with a plain-language definition, such as daily active installs or day-7 retention.
_Avoid_: KPI, stat, measure

**Breakdown**:
A way to split a metric into groups: by platform, runtime, version, country, name, status or item.
_Avoid_: dimension, segment, group-by

**Headline**:
A metric's single figure for a whole period, shown above its chart and on the Overview.
_Avoid_: total (only some headlines are sums), summary number

**Finding**:
A sentence the Overview writes about what changed or where players stop, linking to the dashboard behind it.
_Avoid_: insight, alert

**Funnel**:
For installs first seen in the period, how many reached each stage, in the game's own stage order.

**Dashboard**:
A saved arrangement of metric charts for one game. Default dashboards ship with Maywind; custom ones belong to the game.
_Avoid_: report, board

### What is tuned

**Remote config**:
Named settings a game downloads at launch, published as numbered versions that can be restored.
_Avoid_: feature flags, settings file

**Experiment**:
A comparison in which installs are split into variants that receive different config values.
_Avoid_: test, split test (the admin's page title "A/B tests" is the one exception)

**Variant**:
One group in an experiment and the config values it receives.
_Avoid_: arm, bucket, cohort

### How it is built

**Wire format**:
The shape of what a game sends and the rules it must follow. Permanent once games ship.
_Avoid_: payload schema, protocol

**Game store**:
The one place that knows where a game's data is kept: it appends events, reads one game's data and erases a game.
_Avoid_: database layer, repository

**Metric engine**:
The one place that turns a game's events into metrics, headlines and findings. The admin and AI agents both ask it.
_Avoid_: report, query layer, analytics
