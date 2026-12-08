---

title: Notifications
description: Alerts and scheduled reports tell people what happened without anyone opening the admin, through email, Slack, Discord or a signed webhook.
section: Notifications
order: 0
---

Alerts and reports send to **channels**: email, Slack, Discord or a signed webhook. A member with access to every game sets
a channel up once, under Settings. Each alert and report then picks up to 3 channels.

Background jobs do the checking and the sending. On Cloudflare one cron trigger runs the jobs that are due every 5 minutes.
Where there is no cron, see [Running jobs without cron](/docs/self-hosting/settings/#running-jobs-without-cron).

## In this section

- [x] [Channels and email setup](/docs/notifications/channels/): where notifications go
- [x] [Alerts](/docs/notifications/alerts/): rules over a game's numbers, errors and experiments
- [x] [Scheduled reports](/docs/notifications/reports/): a daily, weekly or monthly message with a game's figures

## Which one to use

- Use an **alert** for something you need to know about the moment it happens: no events for 3 hours, a new crash, a test with
  an answer.
- Use a **report** for something you want to read on a schedule: Monday's figures, the month's errors.
