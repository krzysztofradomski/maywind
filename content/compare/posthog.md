---

title: Maywind and PostHog
description: Maywind and PostHog side by side: features, prices at three sizes, data ownership, when PostHog fits better, and how to move.
section: Resources
order: 4
checked: 2026-12-08
sources:

- https://posthog.com/docs/product-analytics
- https://posthog.com/docs/libraries
- https://posthog.com/docs/libraries/unity
- https://posthog.com/docs/error-tracking
- https://posthog.com/docs/feature-flags/remote-config
- https://posthog.com/docs/experiments
- https://posthog.com/docs/cdp/batch-exports
- https://posthog.com/docs/data-warehouse
- https://posthog.com/docs/product-analytics/subscriptions
- https://posthog.com/docs/posthog-ai
- https://posthog.com/docs/model-context-protocol
- https://posthog.com/docs/self-host
- https://posthog.com/pricing
- https://posthog.com/docs/privacy
- https://posthog.com/docs/privacy/data-collection
- https://www.posthogstatus.com/

---

Every claim about PostHog on this page links to PostHog's own site and was checked on 8 December 2026. Prices and
features change, so follow the links before you decide. "Not stated on their site" means we didn't find it on their
pages. "Not confirmed" means we couldn't read the page that would say it; it doesn't mean PostHog lacks it.

## What each product is for

**PostHog** is a product analytics platform for websites and apps. It bundles product analytics, session replay,
feature flags and experiments, error tracking, surveys, a data warehouse and data pipelines, with an AI analyst and an
MCP server ([product analytics][ph-pa]). It is for any product, not for games in particular. PostHog Cloud runs in the
US or the EU, and a self-hosted "hobby" deploy is published under the MIT licence ([self-host][ph-self]).

**Maywind** is game analytics, remote config and A/B tests that you run yourself: one Cloudflare Worker with a D1
database, in your own Cloudflare account or on your own machines with celld. It is source-available under the
FSL-1.1-MIT licence. It has SDKs for the web (TypeScript), Rust, Swift, Godot and C and C++.

## Features

| Feature               | PostHog                                                                                                                                              | Maywind                                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Web, iOS and Android  | [Yes][ph-libs]                                                                                                                                       | Web SDK in TypeScript; Swift for iOS; Rust, C and C++, Godot, and Capacitor builds of the web SDK for both           |
| Unity                 | [Yes: Windows, Mac, Linux, iOS and Android; WebGL limited; Unity 2021.3 and newer][ph-unity]                                                         | No SDK                                                                                                               |
| Godot                 | [Yes][ph-libs]                                                                                                                                       | Yes, Godot 4.2 and newer                                                                                             |
| C and C++             | [Yes][ph-libs]                                                                                                                                       | Yes                                                                                                                  |
| Rust                  | [Yes][ph-libs]                                                                                                                                       | Yes                                                                                                                  |
| Unreal                | Not stated on their site                                                                                                                             | No plugin                                                                                                            |
| Dashboards            | [Yes][ph-pa]                                                                                                                                         | {{fact:dashboard_count}} built-in dashboards, and custom ones from {{fact:metric_count}} metrics                     |
| Retention and cohorts | [Retention insights][ph-pa]; [cohort tools in their MCP server][ph-mcp]                                                                              | Day 1, 3, 7 and 30, a cohort heatmap, and retention from any start event to any return event                         |
| Funnels               | [Yes][ph-pa]                                                                                                                                         | Yes: by stage, and custom funnels of 2 to 10 steps                                                                   |
| Custom events         | [Yes, with properties][ph-pa]                                                                                                                        | Yes, each with up to 16 fields                                                                                       |
| Purchases             | Not confirmed; in-app purchases not stated on their site                                                                                             | Yes, with no receipt validation                                                                                      |
| Ad revenue            | Not stated on their site                                                                                                                             | Yes, as a field on ad events                                                                                         |
| Errors and crashes    | [Error tracking with stack traces][ph-errors]; [the Unity SDK catches unhandled exceptions][ph-unity]; native crash reports not stated on their site | Error groups with stack traces, versions and regressions. Rust panics can be reported; native crashes are not caught |
| Remote config         | [Remote config flags with payloads][ph-rc]                                                                                                           | Yes, with rules by audience and gradual rollout                                                                      |
| A/B tests             | [Yes][ph-exp]                                                                                                                                        | Yes, up to 10 at once per game, each with a written verdict                                                          |
| Raw data export       | [Batch exports to S3, BigQuery, Snowflake, Postgres, Redshift, Azure Blob and Databricks, with backfill][ph-batch]; [a data warehouse][ph-wh]        | Free: an API, CSV and NDJSON downloads, and a daily export to your own bucket                                        |
| Alerts                | [Alerts on insights][ph-pa]                                                                                                                          | Yes: thresholds, changes, anomalies, silence, new and returning errors, experiment results                           |
| Scheduled reports     | [Subscriptions by email or Slack][ph-subs]                                                                                                           | Yes, by email, Slack, Discord or webhook                                                                             |
| AI assistant          | [PostHog AI, in the app and in Slack (beta)][ph-ai]                                                                                                  | Yes, on Workers AI in your own account, with daily limits you set                                                    |
| MCP server            | [Hosted, free to connect, with a read-only mode][ph-mcp]                                                                                             | Yes, free, with {{fact:mcp_tools}} tools                                                                             |
| Status page           | [Yes][ph-status]                                                                                                                                     | Each deployment has its own, off until you switch it on                                                              |
| Self-hosting          | [A Docker Compose "hobby" deploy, not supported by PostHog, with free-plan features only][ph-self]                                                   | Yes: your Cloudflare account, or your own machines with celld                                                        |
| Where data is stored  | [US or EU (Frankfurt), chosen at sign-up][ph-privacy]                                                                                                | Your Cloudflare account, or your own machines and bucket with celld                                                  |
| Free plan             | [Each month: 1 million events, 5,000 recordings, 1 million flag requests, 100,000 exceptions and more][ph-pricing]                                   | No Maywind plan: the code is free to run. Cloudflare's own plan limits apply                                         |
| How long data is kept | [1 year on the free plan; 2 years pay-as-you-go; up to 7 years on Enterprise][ph-pricing]                                                            | You choose per game: 7 to 3650 days, or forever                                                                      |
| Certifications        | [A HIPAA BAA on higher plans and a DPA for all cloud customers][ph-privacy]; SOC 2 and ISO not stated on their site                                  | None                                                                                                                 |

## Prices at three sizes

PostHog prices by use, per product, with no charge per seat. Product analytics events: the first 1 million a month
are free, then $0.00005 each up to 2 million, $0.0000343 up to 15 million, $0.0000295 up to 50 million, $0.0000218 up
to 100 million, $0.000015 up to 250 million and $0.000009 above that. Their own examples: 10 million events cost $324
a month and 100 million cost $2,618 ([pricing][ph-pricing]). These are the prices for anonymous events; identified
events cost more. Feature flag requests, which remote config uses, are billed on their own: 1 million a month free,
then $0.0001 each.

**Our assumption, not PostHog's:** 50 events per daily active install per day, over 30 days.

| Daily active installs              | PostHog events, per month | Maywind                               |
| ---------------------------------- | ------------------------- | ------------------------------------- |
| About 1,000 (1.5 million events)   | About $25                 | Free to self-host; you pay Cloudflare |
| About 10,000 (15 million events)   | About $496                | Free to self-host; you pay Cloudflare |
| About 100,000 (150 million events) | About $3,368              | Free to self-host; you pay Cloudflare |

These are our arithmetic from their bands; the same sums give their own two examples. They leave out feature flags,
session replay, error tracking and identified events.

Maywind has no licence fee and no plan. Cloudflare bills your account for the Worker, the database and the storage it
uses. [Pricing](/pricing/) estimates that bill for games with up to 10,000 people playing a day, from measurements.

## Data ownership and privacy

**PostHog.** Data is in PostHog Cloud, in the US or the EU, or on your own server if you self-host. You decide what to
collect and are responsible for compliance ([privacy][ph-privacy]). The IP address can be dropped before it is stored,
and EU organisations drop it by default, though GeoIP lookup still runs unless you turn it off. The web SDK uses a
cookie or local storage unless you turn on cookieless mode, and you can opt players out or in
([data collection][ph-collect]). The Unity SDK has opt-out controls ([Unity][ph-unity]). PostHog offers a DPA to all
cloud customers and a HIPAA BAA on its higher plans ([privacy][ph-privacy]).

**Maywind.** The data is in your Cloudflare account, or on your own machines with celld, and no one else has a copy.
Each install gets a random id that is not tied to a device or a person. Maywind stores no IP addresses and no user
agents, only a two-letter country code. In a browser, the SDK keeps its install id and queue in local storage. Players can opt out from inside your game,
and you can erase one install's data from the admin. Maywind holds no certifications.

## Where PostHog is the better choice

- **One tool for more jobs.** Analytics, session replay, feature flags, experiments, surveys, error tracking and a
  warehouse ([product analytics][ph-pa]).
- **Data work.** SQL, a warehouse, and batch exports to many warehouses with backfill of past data
  ([batch exports][ph-batch]).
- **Unity**, along with Godot, Rust, C and C++ and many web and backend libraries ([libraries][ph-libs]).
- **A choice of US or EU cloud**, and a HIPAA path ([privacy][ph-privacy]).
- **No servers to run** on PostHog Cloud, with 1 million events a month free ([pricing][ph-pricing]).

## Moving from PostHog

A PostHog event is a name with properties. In Maywind, a custom event is `design(name, value)` with up to 16 fields,
so most events move one to one. Game events have their own calls: `progress` for stages, `purchase` for money,
`earn` and `spend` for in-game currency, `ad` for ads and `error` for errors. Remote config flags with payloads become
Maywind config keys, read with `config(key, fallback)`, and experiments become Maywind experiments.

**History.** Maywind has no importer, and it accepts events up to 30 days old, so past data stays where it is.
PostHog's batch exports can send a date range of past events to your warehouse ([batch exports][ph-batch]). The free
plan keeps data for 1 year ([pricing][ph-pricing]), so export what you want to keep before you switch.

**Steps.**

1. Deploy Maywind ([self-hosting](/docs/self-hosting/)) and add your game.
2. Ship a build that sends to both for a while, so you can compare the numbers.
3. Check the default rate limit: 5000 requests per 10 seconds per game key, set in `wrangler.jsonc`.
4. Remove the PostHog SDK when you trust the new numbers.

[ph-pa]: https://posthog.com/docs/product-analytics
[ph-libs]: https://posthog.com/docs/libraries
[ph-unity]: https://posthog.com/docs/libraries/unity
[ph-errors]: https://posthog.com/docs/error-tracking
[ph-rc]: https://posthog.com/docs/feature-flags/remote-config
[ph-exp]: https://posthog.com/docs/experiments
[ph-batch]: https://posthog.com/docs/cdp/batch-exports
[ph-wh]: https://posthog.com/docs/data-warehouse
[ph-subs]: https://posthog.com/docs/product-analytics/subscriptions
[ph-ai]: https://posthog.com/docs/posthog-ai
[ph-mcp]: https://posthog.com/docs/model-context-protocol
[ph-self]: https://posthog.com/docs/self-host
[ph-pricing]: https://posthog.com/pricing
[ph-privacy]: https://posthog.com/docs/privacy
[ph-collect]: https://posthog.com/docs/privacy/data-collection
[ph-status]: https://www.posthogstatus.com/
