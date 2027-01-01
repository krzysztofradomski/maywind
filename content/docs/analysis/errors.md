---

title: Errors
description: The Errors page: error groups with counts, versions, platforms and stacks, with statuses, notes and regressions.
section: Analysis
order: 7
---

The **Errors** page lists **error groups**: errors with the same fingerprint, or the same message when sent without one. See
[Errors and stacks](/docs/errors-and-stacks/) for how errors are sent, cleaned and grouped.

## What a group shows

- Its message and severity.
- How many times it happened, and how many players hit it.
- The versions and platforms it was seen in, and when it was first and last seen.
- The last five stack traces, each with a link to [what that player did](/docs/analysis/players/) before it. With the build's
  [source maps](/docs/errors-and-stacks/#source-maps) they name the files and lines you wrote.
- A note.

## Statuses

A group is **open**, **resolved** or **ignored**. Statuses belong to one game.

- **Resolved** records when, and the versions the group had been seen in.
- If it is later seen in a version it was not resolved in, it is **regressed**, and listed first.
- Setting the status a group already has changes only its note. Editing a note never clears a regression.
- **Resolve again** records the versions seen so far afresh.
- A group quiet for 90 days or more cannot be resolved.

## In the demo game

Over 30 days, "Paper Kites" has three groups:

| Message                                              | Severity | Count | Seen in versions    | Platforms |
| ---------------------------------------------------- | -------- | ----- | ------------------- | --------- |
| Audio playback was blocked until the first tap       | warning  | 187   | 1.0.1, 1.1.0, 1.1.1 | all       |
| WebGL: CONTEXT_LOST_WEBGL: loseContext: context lost | critical | 161   | 1.1.0               | ios       |
| TypeError: Cannot read properties of undefined       | error    | 107   | 1.0.1, 1.1.0, 1.1.1 | all       |

The WebGL error was fixed in 1.1.1 and is resolved. The TypeError was resolved in 1.0.1 and came back in a later version,
so it shows as regressed.

## Quality metrics

The Quality dashboard charts error-free sessions, errors by severity, version and platform, players hitting errors and the
top errors.

## Being told

Alerts can tell a channel when an error group is first seen (`new_error`) or when a resolved one comes back
(`regressed_error`). See [Alerts](/docs/notifications/alerts/). A report lists new and regressed errors too.
