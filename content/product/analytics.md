---

title: Game analytics
description: {{fact:metric_count}} game metrics on {{fact:dashboard_count}} dashboards, an overview that says what changed, funnels, retention, errors and a live view. No personal data stored.
section: Product
order: 1
---

Maywind turns the events your game sends into answers: how many installs play, whether they come back, where they stop
and what breaks. The first screen is a few plain sentences, not a wall of charts.

[Open the live demo](https://demo.maywind.app) or [deploy your own](https://deploy.workers.cloudflare.com/?url=https://github.com/krzysztofradomski/maywind).

![The Maywind overview: a headline, findings about retention, a hard level and errors, and key numbers with their change against the period before.](/shots/overview.webp)

## What you get

- **An overview that reads the numbers for you.** It says what changed against the period before, where installs quit
  and what broke, and links each finding to the chart behind it.
- **{{fact:metric_count}} metrics on {{fact:dashboard_count}} dashboards.** Engagement, retention, progression, monetization, economy, custom events, quality,
  performance and audience. Every metric has its definition one click away, and the full list is in the
  [metrics reference](/docs/metrics/).
- **Funnels.** The funnel by stage, and your own funnels of 2 to 10 steps with a time window.

  ![A funnel of stages, with the share of installs that reach each one.](/shots/funnel.webp)

- **Retention.** Day 1, 3, 7 and 30, a retention curve, a cohort heatmap, and retention from any start event to any
  return event.

  ![A retention curve and cohort heatmap.](/shots/retention.webp)

- **Segments, Explore and share links.** Save a set of rules as a segment, ask any metric any question on the Explore
  page, and share a dashboard read-only with a link that can expire.
- **Errors.** Errors are grouped by a fingerprint, so one bug counts once however many installs hit it. A group that
  comes back in a newer version is marked as regressed.
- **Performance.** In a browser the SDK measures load, responsiveness and frame rate by itself. Native SDKs send boot
  time and memory use.
- **A live view.** Watch events arrive as they happen.

  ![The live view: installs moving through the levels, and a list of the latest events.](/shots/live.webp)

## How it works

1. The SDK in your game sends events in small batches, and keeps them on the device while offline.
2. Your Maywind, a Cloudflare Worker with a D1 database, checks and stores them. Error text is cleaned first.
3. The admin app and the [API](/docs/api/) read the same metric engine, so every number means the same thing everywhere.

Maywind counts **installs**, not people: an install is one copy of a game on one device, known only by a random id.
One person on two devices is two installs. It stores no IP addresses or user agents. See [trust](/trust/).

## Keep reading

- [Quickstart](/docs/quickstart/): deploy, add a game and send the first event.
- [Metrics reference](/docs/metrics/) and [event format](/docs/events/)
- [Live ops](/product/live-ops/) and [the AI agent](/product/ai/)
