---

title: Automatic actions
description: What the daily experiment review does on its own, what it never does, and how to be told when a test needs a person.
section: Live ops
order: 4
---

A **daily review** looks at each game's running experiments and acts when the answer is clear. It is the `experiment-review`
job, and it runs once a day from 04:00 UTC, visiting one game per run.

## What it can do

It acts on what the experiment's plan says in `auto`:

| `auto`    | When the answer is clear                                                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `off`     | Nothing. The verdict is shown and you decide. This is the default.                                                                                            |
| `stop`    | Stops a loser, or a test with no difference.                                                                                                                  |
| `rollout` | Does what `stop` does, and rolls out a winner to everyone. When the test had an audience, it rolls out to that audience only, as the rule `exp:<id>` at 100%. |

## What it never does

A **guardrail** hurt or a **broken split** is never acted on. It is noted in the audit log for a person to look at, and an
`experiment` [alert](/docs/notifications/alerts/) tells its channels.

## It also keeps the live config right

The review writes the live config again when the copy that games download is behind the database. That happens if a key-store
write fails after a rollout or a stop.

## Being told

- An `experiment` alert fires when a running experiment has an answer. It also receives the review's "needs you" notice for
  its game.
- A [scheduled report](/docs/notifications/reports/) can include running experiments' verdicts.

## Choosing a setting

- Start with `off` and read verdicts yourself until you trust the plan.
- Use `stop` to end tests that have clearly failed, so they do not run forever.
- Use `rollout` only for changes you would be happy to ship to everyone without looking.

## Limits

The review visits one game per run, in id order, and keeps its place, so it covers at most 288 games a day. See
[Limits and costs](/docs/self-hosting/limits/). To see its last run and last error, call `GET /api/jobs`.
