---

title: Glossary
description: The words Maywind uses for games, installs, events, metrics, experiments and members, in one list.
section: Getting started
order: 4
---

These are the words the admin, the API and these docs share. An **install** is one copy of a game on one device, and
it is what Maywind counts. It is never called a user or a player in a number.

## What is measured

### Game

One title a studio collects data for. Its events, config, experiments and dashboards belong to that game; members, links, API tokens and the audit log belong to the deployment.

### Install

One copy of a game on one device, known only by a random id. One person on two devices is two installs.

### Session

One stretch of play by an install, from launch until the game has been in the background for five minutes.

### Measurement

A number the SDK takes by itself in the browser, with no call from the game: how fast it loaded, how it responded, how smoothly it ran. Timings are reported as the 75th percentile: three in four sessions were at least that fast.

### Event

One thing a game reports: a session starting or ending, progress, a custom event, a purchase, currency earned or spent, an ad, an error.

### Stage

A named step of a game's progression that an install starts, completes or fails.

### Custom event

An event whose name the game chooses, with an optional number attached.

### Field

A named value attached to an event: text, a number or true/false. An event carries up to 16, and text is cut to 100 characters.

### Error detail

The stack trace or other text that comes with an error's message, up to 4000 characters. Query strings and credentials in URLs, and home-folder names, are removed before it is stored.

### Fingerprint

A short code the Worker computes from an error's message and the first frame of the game's own code, so the same bug groups together across builds and players.

### Event number

An event's number within its session: 0 for the first, then up by 1 (`n` on the wire). The Worker stores an event with the same install, session and number once, so a resent batch adds nothing.

### SDK id

The SDK's name and version, such as `ts/1.0.0`, that every batch carries so the Setup page can show which builds a game runs.

### Platform

The OS an install runs on: ios, android, windows, macos, linux, tvos, visionos, or other. The SDK detects it; an iPad game installed on a Mac is macos, an iPad's Safari is ios.

### Runtime

How the game reached the player: browser (a web page) or app (anything installed, Electron and Capacitor included). The SDK detects it.

### First day

The earliest day an install was seen. Retention and cohorts count from it.

## What is shown

### Metric

One named number about a game with a plain-language definition, such as daily active installs or day-7 retention.

### Breakdown

A way to split a metric into groups: by platform, runtime, version, country, name, status or item.

### Segment

A saved set of rules, matching all of them or any of them, that picks installs (payers on Windows, installs that finished the tutorial this week). Narrowing a chart to one filters every metric to those installs; up to four can be compared as lines. It filters; it doesn't split.

### Rule

One condition in a segment: an install's platform, runtime, version or country; when it was first seen; that it did, or did not do, an event; how much it spent; or an event field compared to a value. An event is picked by type, and optionally by name (a trailing * makes it a prefix) and status.

### Headline

A metric's single figure for a whole period, shown above its chart and on the Overview.

### Finding

A sentence the Overview writes about what changed or where players stop, linking to the dashboard behind it.

### Integration health

What the Setup page shows about a game's connection: what has arrived and when, the batches that were refused with the reason and a fix, the SDKs and versions seen, and the latest events.

### Funnel

How many installs got through a series of steps in order. The stage funnel counts, for installs first seen in the period, how many reached each stage in the game's own stage order. A custom funnel is saved by the game and has 2 to 10 steps and a window; it counts installs that did its first step in the period.

### Funnel step

One event in a custom funnel, picked like a segment's event (type, and optionally name and status). A step counts only if it comes strictly after the step before it, within the window.

### Window

How long a custom funnel gives an install to finish, from 1 to 720 hours, counted from its first step-1 event in the period. Doing step 1 again later does not restart it.

### Distribution

A number drawn as bars, where each bar counts the sessions or installs whose value fell in a range, with the median and 90th percentile marked: how long sessions last, how many attempts a stage takes, how much payers spend.

### Feature matrix

Every custom event as a point: how many of the period's active installs did it (reach) against how often those installs did it per active day (frequency). Top right is core, bottom right tried once.

### Reporting currency

The one currency a deployment's revenue is shown in, when set: each purchase is converted at the ECB's rate for its day. Unset, revenue stays in each game's main currency and is never added across currencies.

### Export

A game's events and installs written out of Maywind: downloaded as a file from the Data page, read a page at a time from the raw events API, or written every day at 02:00 UTC to the studio's own bucket as gzipped NDJSON.

### Retention period

How many days a game keeps its events (7 to 3650, or forever). Events of days before the cut-off are deleted each day; the game's installs stay.

### Erasure

Deleting one install's events and records from a game on its player's request, by the install id the game shows (`installId()`). It can't be undone; a later batch from the same install is counted as a new install.

### Error group

All errors with one fingerprint (or one message, when sent without), with a status of open, resolved or ignored and a note. Statuses belong to one game.

### Regressed

An error group that was resolved and has since been seen in a game version it was not resolved in. It is listed first, and resolving again records the versions seen so far afresh.

### Template

A dashboard layout saved for every game, to start a game's dashboard from. Owners, and admins with all games, save it. A chart whose segment or funnel the new game doesn't have shows as deleted.

### Share link

A secret address that shows one custom dashboard of a game, read-only, to someone who isn't signed in. It changes only the period and the filter bar, shows only the charts as drawn on that dashboard, and can expire or be revoked. It is shown once, and it stops working when the member who made it loses access.

### Portfolio

Every game a member can see side by side on the Games page: headline numbers for the last 7 or 30 days against the period before, with a total row.

### Dashboard

A saved arrangement of metric charts for one game. Default dashboards ship with Maywind; custom ones belong to the game.

## What is tuned

### Remote config

Named settings a game downloads at launch, published as numbered versions that can be restored.

### Experiment

A comparison in which installs are split into variants that receive different config values.

### Variant

One group in an experiment and the config values it receives.

### Config rule

A set of config values laid over the base values for the installs in its audience, up to its rollout. Rules apply in order, so a later one wins a key. Not a segment's Rule, which is one condition.

### Audience

Who a config rule or an experiment applies to: platforms, runtimes, versions and countries, or a saved segment. Empty means everyone.

### Rollout

The whole percent of an audience's installs that get a rule, chosen by a stable hash of the install so the same installs stay in as the percent grows. Also sending an experiment's winning variant to everyone or to a share of players (of the experiment's audience, when it had one).

### Verdict

What an experiment's results say under its plan: still collecting, a winner, a loser, no difference, a guardrail hurt or a broken split, with a sentence and the next step (wait, stop, roll out).

### Guardrail

A metric an experiment must not hurt (D1 retention and error-free sessions). A winner that significantly hurts one is reported as a guardrail verdict, not a win.

### Sample ratio mismatch

Installs split across variants differently from the weights asked for, by more than chance allows (a chi-square check). The split is broken, so no result is trusted.

### Agent

The chat in the admin that answers questions about one game from its numbers, on the deployment's own Workers AI. It reads with the same tools as MCP, never changes anything itself, and proposes changes instead.

### Proposal

A config change the agent suggests, shown key by key against the live config with Apply and Dismiss. Nothing is published until a member who can tune the game applies it, and only if the config is still at the version the proposal was made against.

## Who uses the admin

### Member

A person who uses the admin, with a name, email, password, role and access to all games or selected games.

### Role

What a member or API token can do: viewer, editor, admin or owner. Game access says which games they can do it for.

### Viewer

A role that reads a game's data and settings without changing them.

### Editor

A role that also saves custom dashboards, publishes remote config and manages experiments for its games.

### Admin

A role that also manages games and members within its own access. Adding games needs access to all games.

### Owner

A role with access to every game and member. The admin token acts as an owner too.

### API token

A secret starting with `mw_` that lets a script or agent call Maywind with a chosen role, games, write setting and optional expiry. It is shown once and never has more access than its member has now. It cannot manage members or create tokens.

### Invite

A link a member follows to set their first password. It is shown once, works once and lasts 7 days.

### Reset link

A link a member follows to replace their password. It is shown once, works once and lasts 1 day.

### Audit log

The deployment's history of successful changes: who did what, when, to which game and target. It keeps no passwords, tokens or hashes.

## Alerts and reports

### Alert

A rule over one game's numbers, errors, refused batches or experiments that tells its channels when it starts to hold, again once a day while it keeps holding, and once when it stops. It can be muted. A game has up to 50, 5 of them checked every 5 minutes.

### Report

A message sent on a schedule (daily, weekly or monthly) with a game's figures, findings, experiments and errors, or one line per game for the portfolio. It sends what the member who set it up can see.

### Channel

A place alerts and reports go: email, Slack, Discord or a signed webhook. Set up once for the deployment, in Settings, and chosen by each alert and report (up to 3).

### Job

Background work the deployment does on a schedule: checking alerts, sending reports, reviewing experiments, housekeeping. One cron trigger runs the jobs that are due every 5 minutes, or `POST /api/jobs/run` does where there is no cron.

### Heartbeat

The status job's check of each component every 5 minutes. The status page reads uptime from it, and a missing heartbeat counts as down.
