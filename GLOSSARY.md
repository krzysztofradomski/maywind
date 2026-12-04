# Maywind

Game analytics, remote config and experiments that a studio runs in its own Cloudflare account. This is the language the code, the admin and the docs share.

## Language

### What is measured

**Game**:
One title a studio collects data for. Its events, config, experiments and dashboards belong to that game; members, links, API tokens and the audit log belong to the deployment.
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

**Field**:
A named value attached to an event: text, a number or true/false. An event carries up to 16, and text is cut to 100 characters.
_Avoid_: property, attribute, parameter, tag

**Error detail**:
The stack trace or other text that comes with an error's message, up to 4000 characters. Query strings and credentials in URLs, and home-folder names, are removed before it is stored.
_Avoid_: stack, trace, payload

**Fingerprint**:
A short code the Worker computes from an error's message and the first frame of the game's own code, so the same bug groups together across builds and players.
_Avoid_: hash, signature, error id

**Event number**:
An event's number within its session: 0 for the first, then up by 1 (`n` on the wire). The Worker stores an event with the same install, session and number once, so a resent batch adds nothing.
_Avoid_: sequence number, event counter, event id, install counter

**SDK id**:
The SDK's name and version, such as `ts/1.0.0`, that every batch carries so the Setup page can show which builds a game runs.
_Avoid_: user agent, client version (the game's own version is separate)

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

**Segment**:
A set of rules that picks installs (payers on Windows, installs that finished the tutorial this week), which narrows every metric to those installs. It filters; it doesn't split. `SEGMENTS` in `src/catalogue.ts` is an older name for the four breakdowns and filters an install starts with (platform, runtime, version, country), not a segment.
_Avoid_: cohort (that is installs by first day), audience, filter (the platform, runtime, version and country pickers)

**Headline**:
A metric's single figure for a whole period, shown above its chart and on the Overview.
_Avoid_: total (only some headlines are sums), summary number

**Finding**:
A sentence the Overview writes about what changed or where players stop, linking to the dashboard behind it.
_Avoid_: insight, alert

**Integration health**:
What the Setup page shows about a game's connection: what has arrived and when, the batches that were refused with the reason and a fix, the SDKs and versions seen, and the latest events.
_Avoid_: diagnostics, status page, debug view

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

### Who uses the admin

**Member**:
A person who uses the admin, with a name, email, password, role and access to all games or selected games.
_Avoid_: user, player, install, seat

**Role**:
What a member or API token can do: viewer, editor, admin or owner. Game access says which games they can do it for.
_Avoid_: permission level, tier, rank

**Viewer**:
A role that reads a game's data and settings without changing them.
_Avoid_: reader, guest, read-only user

**Editor**:
A role that also saves custom dashboards, publishes remote config and manages experiments for its games.
_Avoid_: analyst, contributor

**Admin**:
A role that also manages games and members within its own access. Adding games needs access to all games.
_Avoid_: superuser, owner (an owner has a separate role)

**Owner**:
A role with access to every game and member. The admin token acts as an owner too.
_Avoid_: root, superadmin, admin (an admin can be limited to selected games)

**API token**:
A secret starting with `mw_` that lets a script or agent call Maywind with a chosen role, games, write setting and optional expiry. It is shown once and never has more access than its member has now. It cannot manage members or create tokens.
_Avoid_: API key, public key, admin token, password

**Invite**:
A link a member follows to set their first password. It is shown once, works once and lasts 7 days.
_Avoid_: invitation code, signup link, reset link

**Reset link**:
A link a member follows to replace their password. It is shown once, works once and lasts 1 day.
_Avoid_: temporary password, recovery code, invite

**Audit log**:
The deployment's history of successful changes: who did what, when, to which game and target. It keeps no passwords, tokens or hashes.
_Avoid_: event log, activity feed, game events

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
