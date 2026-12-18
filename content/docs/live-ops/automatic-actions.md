---

title: Automatic actions
description: What the daily experiment review does on its own, what it never does, and how to be told when a test needs a person.
section: Live ops
order: 4
---

A **daily review** looks at each game's running experiments and tells you when the answer is clear. It is the `experiment-review`
job, and it runs once a day from 04:00 UTC, visiting one game per run.

## What it can do

What it tells you depends on what the experiment's plan says in `auto`:

| `auto`    | When the answer is clear                                                                                                                  |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `off`     | Nothing. The verdict is shown and you decide. This is the default.                                                                        |
| `stop`    | Tells you the test has an answer (a winner, a loser or no difference): stop it from the Experiments page.                                 |
| `rollout` | Tells you a winner is ready: roll it out from the Experiments page. A loser or no difference is put to you for stopping, as under `stop`. |

## What it never does

It never stops a test, and never changes the config's values or rules. A verdict rests on what game clients send, and anyone with
the game's public key can send that, so a stop or a rollout always waits for a person.

A **guardrail** hurt or a **broken split** is never acted on. It is noted in the audit log for a person to look at, and an
`experiment` [alert](/docs/notifications/alerts/) tells its channels. So is a test waiting to be stopped or rolled out.

## It also keeps the live config right

The review writes the live config again when the copy that games download is behind the database. That happens if a key-store
write fails after a member's rollout or stop.

## Being told

- An `experiment` alert fires when a running experiment has an answer. It also receives the review's "needs you" notice for
  its game.
- A [scheduled report](/docs/notifications/reports/) can include running experiments' verdicts.

## Choosing a setting

- Start with `off` and read verdicts yourself until you trust the plan.
- Use `stop` to be told when a test has an answer, so it does not run forever unnoticed.
- Use `rollout` to be told when a winner is ready to roll out, and when a test failed.

## Limits

The review visits one game per run, in id order, and keeps its place, so it covers at most 288 games a day. See
[Limits and costs](/docs/self-hosting/limits/). To see its last run and last error, call `GET /api/jobs`.
