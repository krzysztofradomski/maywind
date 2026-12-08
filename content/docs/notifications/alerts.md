---

title: Alerts
description: Rules over a game's numbers, errors, refused batches and experiments that tell a channel when they start to hold, once a day while they do, and when they stop.
section: Notifications
order: 2
---

An **alert** is a rule over one game's numbers, errors, refused batches or experiments. It tells its channels when the rule
starts to hold, again once a day while it keeps holding, and once when it stops.

Anyone who can analyse the game (editors and higher) makes alerts on the game's **Alerts** page, or with the API
(`/api/games/{game}/alerts`). A game has up to 50, of which up to 5 are checked every 5 minutes. Each has a rule, up to 3
channels, and a state (ok or firing) with what its last check saw, in words.

## Kinds

| Kind              | Fires when                                                                                                                                                                         | Checked                              |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `threshold`       | A metric is above or below a value: in the last full hour (`1h`, for metrics counted by the hour), yesterday (`24h`) or over the last 7 days                                       | `1h`: every 5 minutes. Others: daily |
| `change`          | A metric moved by at least N% in its bad direction (either direction for a metric with no good side): yesterday against the day before, or the last 7 days against the 7 before    | Daily                                |
| `anomaly`         | Yesterday is more than N standard deviations (1 to 10, default 3) outside the mean of the 28 days before, in the metric's bad direction. Needs 14 of those 28 days to have a value | Daily                                |
| `quiet`           | The game sent no events for N hours (1 to 168)                                                                                                                                     | Every 5 minutes                      |
| `refusals`        | At least N batches were refused in the last hour (the ones the Setup page's Health card counts)                                                                                    | Every 5 minutes                      |
| `new_error`       | An error group was first seen yesterday                                                                                                                                            | Daily                                |
| `regressed_error` | A resolved error group came back in a later version                                                                                                                                | Daily                                |
| `experiment`      | A running experiment has an answer: winner, loser, no difference, a guardrail hurt or a broken split                                                                               | Daily                                |

Metric rules (`threshold`, `change`, `anomaly`) take any metric that is one number a period, such as `dau`, `d1` or `errors`,
and optionally a saved [segment](/docs/analysis/segments/). They read the same runners the charts do.

Daily checks run from 01:00 UTC. The 5-minute checks share one job across every game, the longest unchecked first and as many
as a tick's budget allows. So the more 5-minute alerts a deployment has, the longer each waits between checks.

## One notice, a reminder, back to normal

- The first check that fires tells the alert's channels.
- While it keeps firing, it tells them again once a day ("Still firing"). A daily alert does so at its first check of each day,
  and a 5-minute alert 24 hours after it last told them.
- The first check that no longer fires says "Back to normal", once.
- A check that changes nothing sends nothing.

## Whose it is

An alert is checked only while the member who set it up, or last edited it, can still analyse the game. An alert set up with
the admin token is checked only while the deployment has one. Otherwise nothing is checked or sent, and the alert says why:
edit it to make it yours, or delete it.

Alerts are set up while signed in or with the admin token, not with an API token.

## Mute and check now

- **Mute.** A muted alert is still checked, so its state and last sentence stay current, but it tells no one, for 1 to 168
  hours. The admin's button mutes for 24. Send 0 hours to the API to unmute.
- A firing hidden by a mute is not lost: the first check after the mute ends counts as a reminder. An alert that was told,
  and got better while muted, says "Back to normal" at the first check after the mute.
- **Check now** shows what the rule sees at this moment. It changes nothing and sends nothing.

## Useful first alerts

- `quiet`, 3 hours: the game stopped sending. A new build may have broken the SDK, or the address changed.
- `refusals`, 10 batches: something your game sends is being turned away. See the Health card.
- `new_error`: a new crash group.
- `change` on `d1`, 20%: a release hurt day-1 retention.
- `experiment`: a test has an answer.
