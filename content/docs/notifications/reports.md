---

title: Scheduled reports
description: A message on a schedule with a game's figures, findings, experiments and errors, as plain HTML and text, to email, Slack, Discord or a webhook.
section: Notifications
order: 3
---

A **report** is a message sent on a schedule: a game's headline figures against the period before, its findings, its running
experiments' verdicts, and its new and regressed errors.

## What is in it

- Each section can be switched off.
- The figures can be narrowed to a saved [segment](/docs/analysis/segments/).
- The link can open a dashboard you choose.

It is plain HTML with inline styles, no images and no scripts, with sparklines as text, and a plain-text version too. So any
mail client, Slack or a webhook shows it. The **Reports** page previews it in a sandboxed frame and has **Send now**.

## Schedule

- Every day, week or month. A week is on a weekday (0 is Sunday). A month is on a day from 1 to 28.
- At an hour, in UTC.
- A daily report covers yesterday, a weekly one the last 7 full days, and a monthly one the last 30.

The reports job runs every 5 minutes and sends a report once for each slot, the longest unsent first. A report that has been
sent for a slot is not sent again, whether it went by schedule or with Send now.

## Who it sends as

A report sends what the member who set it up can see when it goes out, and editing a report makes it the editor's. If that
member was removed or disabled, or can no longer analyse the game, nothing is sent and the report says why: edit it to make it
yours, or delete it.

Reports are set up while signed in or with the admin token, not with an API token or a share link. Email goes from the From
address in Settings.

## Limits

- Up to 20 reports in a deployment, 10 at most for one game or for the portfolio, with up to 3 channels each.
- A **portfolio report**, made from the [Portfolio](/docs/analysis/portfolio/) page by members with access to every game, has one
  line of figures for each game its maker sees, in name order, at most 10 games. It says how many more there are.

See [Channels and email setup](/docs/notifications/channels/) for where reports go.
