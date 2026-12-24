---

title: Maywind docs
description: How to run Maywind, send your game's events, and read what they say. Start here.
section: Getting started
order: 0
---

Maywind is game analytics, remote config and A/B tests in one Cloudflare Worker that you run yourself. These pages
explain how to set it up, how to send events from your game, and how to read what comes back.

New here? Do the [Quickstart](/docs/quickstart/). You will deploy Maywind, add a game and see its first event in about
ten minutes.

The words on these pages mean one thing each. A **player** is counted as one copy of a game on one
device, an **install**, so one person on two devices is two players. The [Glossary](/docs/glossary/) has the rest.

## Where to find things

- [x] Getting started: [Quickstart](/docs/quickstart/), [Plan your events](/docs/plan-events/), [Members and roles](/docs/members/), [Glossary](/docs/glossary/)
- [x] SDKs: [Choosing an SDK](/docs/choosing-an-sdk/), [Privacy and opt-out](/docs/privacy-and-opt-out/), [Offline and queues](/docs/offline-and-queues/), and one page for each [SDK](/docs/sdks/)
- [x] Events: [Event reference](/docs/events/), [Event fields](/docs/event-fields/), [Errors and stacks](/docs/errors-and-stacks/), [Measurements](/docs/measurements/)
- [x] Analysis: [Overview and findings](/docs/analysis/), [Metrics reference](/docs/metrics/), and the pages for dashboards, Explore, segments, funnels, retention, distributions, errors, the portfolio and share links
- [x] Live ops: [Remote config, rules, experiments and automatic actions](/docs/live-ops/)
- [x] Notifications: [Channels, alerts and scheduled reports](/docs/notifications/)
- [x] AI: [The agent, the MCP server and what they cost](/docs/ai/)
- [x] Data: [Raw events API, exports, warehouse recipes, retention, erasure and the reporting currency](/docs/data/)
- [x] Self-hosting: [Deploy, settings, upgrading, celld, the status page and limits](/docs/self-hosting/)
- [x] REST API: [REST API reference](/docs/api/) and [Authentication and tokens](/docs/api-authentication/)

The source is on [GitHub]({{fact:repository}}). To change the code, start with [how it is built]({{fact:repository}}/blob/main/doc/development.md).
