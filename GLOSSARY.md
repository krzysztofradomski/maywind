# Maywind

Game analytics, remote config and experiments that a studio runs in its own Cloudflare account. This is the language the code, the admin and the docs share.

## Language

### What is measured

**Game**:
One title a studio collects data for. Its events, config, experiments and dashboards belong to that game; members, links, API tokens and the audit log belong to the deployment.
_Avoid_: tenant, app, title. "Project" means the same thing in storage names only.

**Install**:
One copy of a game on one device, known only by a random id. One person on two devices is two installs. In a browser, where nothing is installed, it is one browser at one web address.
_Avoid_: user, device, account

**Player**:
What the admin and the docs call an install when counting who plays: daily players, new players, revenue per player. Maywind can't tell people apart, so one person on two devices counts as two players. Names in the API and in exports say install (`new_installs`, `install`).
_Avoid_: user, active install (as a label)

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
One named number about a game with a plain-language definition, such as daily players or day-7 retention.
_Avoid_: KPI, stat, measure

**Source**:
Where a web player's first visit came from: the link's `utm_source`, else the host of the site that linked to the game, else `direct`. It belongs to the install and never changes. A `resource` event's status is also called source (the opposite of a sink); that one is an in-game currency's, not a player's.
_Avoid_: referrer, channel (that is where alerts go), campaign, acquisition

**Breakdown**:
A way to split a metric into groups: by platform, runtime, version, country, source, name, status or item.
_Avoid_: dimension, group-by (a segment filters; it doesn't split)

**Segment**:
A saved set of rules, matching all of them or any of them, that picks players (payers on Windows, players who finished the tutorial this week). Narrowing a chart to one filters every metric to those players; up to four can be compared as lines. It filters; it doesn't split. `SEGMENTS` in `src/catalogue.ts` is an older name for the four breakdowns and filters a player starts with (platform, runtime, version, country, source), not a segment.
_Avoid_: cohort (that is installs by first day), audience, filter (the platform, runtime, version, country and source pickers)

**Rule**:
One condition in a segment: an install's platform, runtime, version, country or source; when it was first seen; that it did, or did not do, an event; how much it spent; how long it played; or an event field compared to a value. An event is picked by type, and optionally by name (a trailing * makes it a prefix) and status.
_Avoid_: filter, condition, criterion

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
How many players got through a series of steps in order. The stage funnel counts, for players first seen in the period, how many reached each stage, the most reached first. A custom funnel is saved by the game and has 2 to 10 steps and a window; it counts players who did its first step in the period.
_Avoid_: conversion path, flow

**Funnel step**:
One event in a custom funnel, picked like a segment's event (type, and optionally name and status). A step counts only if it comes strictly after the step before it, within the window.
_Avoid_: stage (a stage is the game's own progression step)

**Window**:
How long a custom funnel gives a player to finish, from 1 to 720 hours, counted from its first step-1 event in the period. Doing step 1 again later does not restart it.
_Avoid_: timeout, session window, period (the chart's date range)

**Distribution**:
A number drawn as bars, where each bar counts the sessions or players whose value fell in a range, with the median and 90th percentile marked: how long sessions last, how many attempts a stage takes, how much payers spend.
_Avoid_: histogram, spread (a chart's title may say "spread"), average

**Feature matrix**:
Every custom event as a point: how many of the period's active players did it (reach) against how often those players did it per active day (frequency). Top right is core, bottom right tried once.
_Avoid_: heatmap, scatter plot, adoption chart

**Reporting currency**:
The one currency a deployment's revenue is shown in, when set: each purchase is converted at the ECB's rate for its day. Unset, revenue stays in each game's main currency and is never added across currencies.
_Avoid_: base currency, home currency, exchange

**Export**:
A game's events and installs written out of Maywind: downloaded as a file from the Data page, read a page at a time from the raw events API, or written every day at 02:00 UTC to the studio's own bucket as gzipped NDJSON.
_Avoid_: backup, dump, sync

**Retention period**:
How many days a game keeps its events (7 to 3650, or forever). Events of days before the cut-off are deleted each day; the game's installs stay.
_Avoid_: TTL, expiry, data lifetime

**Erasure**:
Deleting one install's events and records from a game on its player's request, by the install id the game shows (`installId()`). It can't be undone; a later batch from the same install is counted as a new install.
_Avoid_: deletion request, GDPR delete, wipe

**Error group**:
All errors with one fingerprint (or one message, when sent without), with a status of open, resolved or ignored and a note. Statuses belong to one game.
_Avoid_: issue, crash, bug

**Regressed**:
An error group that was resolved and has since been seen in a game version it was not resolved in. It is listed first, and resolving again records the versions seen so far afresh.
_Avoid_: reopened (reopening is a person setting it back to open), recurring

**Template**:
A dashboard layout saved for every game, to start a game's dashboard from. Owners, and admins with all games, save it. A chart whose segment or funnel the new game doesn't have shows as deleted.
_Avoid_: preset (built-in dashboards are default dashboards), blueprint

**Share link**:
A secret address that shows one custom dashboard of a game, read-only, to someone who isn't signed in. It changes only the period and the filter bar, shows only the charts as drawn on that dashboard, and can expire or be revoked. It is shown once, and it stops working when the member who made it loses access.
_Avoid_: public link, embed, guest access

**Portfolio**:
Every game a member can see side by side on the Games page: headline numbers for the last 7 or 30 days against the period before, with a total row.
_Avoid_: overview (that is one game's), dashboard

**Dashboard**:
A saved arrangement of metric charts for one game. Default dashboards ship with Maywind; custom ones belong to the game.
_Avoid_: report, board

**Arrangement**:
The order of a game's dashboards in the sidebar, and which are hidden from it. Everyone who sees the game shares it. A hidden dashboard still opens by its address.
_Avoid_: layout (that is a dashboard's charts), favourites

### What is tuned

**Remote config**:
Named settings a game downloads at launch, published as numbered versions that can be restored.
_Avoid_: feature flags, settings file

**Experiment**:
A comparison in which players are split into variants that receive different config values.
_Avoid_: test, split test (the admin's page title "A/B tests" is the one exception)

**Variant**:
One group in an experiment and the config values it receives.
_Avoid_: arm, bucket, cohort

**Config rule**:
A set of config values laid over the base values for the players in its audience, up to its rollout. Rules apply in order, so a later one wins a key. Not a segment's Rule, which is one condition.
_Avoid_: override, flag

**Audience**:
Who a config rule or an experiment applies to: platforms, runtimes, versions and countries, or a saved segment. Empty means everyone.
_Avoid_: targeting, cohort

**Rollout**:
The whole percent of an audience's players who get a rule, chosen by a stable hash of the install id so the same players stay in as the percent grows. Also sending an experiment's winning variant to everyone or to a share of players (of the experiment's audience, when it had one).
_Avoid_: traffic (the share of an audience that is in an experiment)

**Verdict**:
What an experiment's results say under its plan: still collecting, a winner, a loser, no difference, a guardrail hurt or a broken split, with a sentence and the next step (wait, stop, roll out).
_Avoid_: result (the per-variant numbers), significance

**Guardrail**:
A metric an experiment must not hurt (D1 retention and error-free sessions). A winner that significantly hurts one is reported as a guardrail verdict, not a win.
_Avoid_: secondary metric

**Sample ratio mismatch**:
Installs split across variants differently from the weights asked for, by more than chance allows (a chi-square check). The split is broken, so no result is trusted.
_Avoid_: SRM, bad split

**Agent**:
The chat in the admin that answers questions about one game from its numbers, on the deployment's own Workers AI or an OpenAI-compatible provider it names. It reads with the same tools as MCP, never changes anything itself, and proposes changes instead.
_Avoid_: assistant, bot, copilot

**Proposal**:
A config change the agent suggests, shown key by key against the live config with Apply and Dismiss. Nothing is published until a member who can tune the game applies it, and only if the config is still at the version the proposal was made against.
_Avoid_: suggestion, draft, pending change

### Who uses the admin

**Principal**:
Whoever a request acts as, once its credential is checked: a member, an API token, a share link or the admin token, each reduced to a role, game access and whether it may write. Every permission check reads the principal, never the credential (`Principal` in `src/roles.ts`).
_Avoid_: user, actor (the audit log's word for who did a change), caller, identity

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

### Alerts and reports

**Alert**:
A rule over one game's numbers, errors, refused batches or experiments that tells its channels when it starts to hold, again once a day while it keeps holding, and once when it stops. It can be muted. A game has up to 50, 5 of them checked every 5 minutes.
_Avoid_: monitor, trigger, notification rule

**Report**:
A message sent on a schedule (daily, weekly or monthly) with a game's figures, findings, experiments and errors, or one line per game for the portfolio. It sends what the member who set it up can see.
_Avoid_: digest, export, summary email

**Channel**:
A place alerts and reports go: email, Slack, Discord or a signed webhook. Set up once for the deployment, in Settings, and chosen by each alert and report (up to 3).
_Avoid_: integration, destination, recipient, webhook (a webhook is one kind of channel)

**Job**:
Background work the deployment does on a schedule: checking alerts, sending reports, reviewing experiments, housekeeping. One cron trigger runs the jobs that are due every 5 minutes, or `POST /api/jobs/run` does where there is no cron.
_Avoid_: task, cron job, worker

**Heartbeat**:
The status job's check of each component every 5 minutes. The status page reads uptime from it, and a missing heartbeat counts as down.
_Avoid_: ping, health check (the Health card on Setup is a different thing: a game's integration)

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
