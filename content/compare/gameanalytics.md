---

title: Maywind and GameAnalytics
description: Maywind and GameAnalytics side by side: features, prices at three sizes, data ownership, when GameAnalytics fits better, and how to move.
section: Resources
order: 1
checked: 2026-12-08
sources:

- https://www.gameanalytics.com/
- https://www.gameanalytics.com/pricing
- https://www.gameanalytics.com/mcp-server
- https://gameanalytics.com/trust
- https://www.gameanalytics.com/trust/privacy-notice
- https://docs.gameanalytics.com/event-tracking-and-integrations/sdks-and-collection-api/sdks-overview
- https://docs.gameanalytics.com/products-and-features/analytics-iq/overview
- https://docs.gameanalytics.com/products-and-features/iq-pro-features
- https://docs.gameanalytics.com/event-tracking-and-integrations/advanced-tracking/custom-dimensions
- https://docs.gameanalytics.com/event-tracking-and-integrations/data-retention-and-limits/data-retention-practices
- https://docs.gameanalytics.com/event-tracking-and-integrations/event-collection-settings
- https://docs.gameanalytics.com/ai-tools/ga-mcp-self-hosted
- https://docs.gameanalytics.com/settings-and-billing/service-level-agreement
- https://docs.gameanalytics.com/events-metrics-and-filtering/event-types/event-types-introduction

---

Every claim about GameAnalytics on this page links to GameAnalytics' own site and was checked on 8 December 2026.
Prices and features change, so follow the links before you decide. Where their site doesn't say something, this page
says "not stated on their site".

## What each product is for

**GameAnalytics** is a hosted game analytics platform. Its products are AnalyticsIQ (acquisition, engagement,
monetisation, segments, A/B tests and rollouts), PipelineIQ (raw data, export, a warehouse and APIs), MarketIQ
(benchmarks, app trends and ad insights), an AI agent and an MCP server. It serves mobile, Roblox, VR and AR, and PC and
console games ([home page][ga-home]).

**Maywind** is game analytics, remote config and A/B tests that you run yourself: one Cloudflare Worker with a D1
database, in your own Cloudflare account or on your own machines with celld. It is source-available under the
FSL-1.1-MIT licence. It has SDKs for the web (TypeScript), Rust, Swift, Godot and C and C++.

## Features

| Feature               | GameAnalytics                                                                                         | Maywind                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Web SDK               | [Yes, JavaScript and HTML5][ga-sdks]                                                                  | Yes, one TypeScript file with no dependencies                                                                        |
| iOS and Android       | [Yes, an SDK for each][ga-sdks]                                                                       | Swift for iOS; Rust, C and C++, Godot, and Capacitor builds of the web SDK for both                                  |
| Unity                 | [Yes][ga-sdks]                                                                                        | No SDK                                                                                                               |
| Unreal                | [Yes][ga-sdks]                                                                                        | No plugin                                                                                                            |
| Godot                 | [Yes][ga-sdks]                                                                                        | Yes, Godot 4.2 and newer                                                                                             |
| C and C++             | [Yes, C++][ga-sdks]                                                                                   | Yes                                                                                                                  |
| Rust                  | Not stated on their site ([SDK list][ga-sdks])                                                        | Yes                                                                                                                  |
| Other engines         | [Roblox, Flutter, GameMaker, Defold, Cocos2D, Construct and more][ga-sdks]                            | No                                                                                                                   |
| Dashboards            | [Built-in and custom][ga-aiq]                                                                         | {{fact:dashboard_count}} built-in dashboards, and custom ones from {{fact:metric_count}} metrics                     |
| Retention and cohorts | [Yes; custom start and return triggers need AnalyticsIQ Pro][ga-pro]                                  | Day 1, 3, 7 and 30, a cohort heatmap, and retention from any start event to any return event                         |
| Funnels               | [Yes][ga-aiq]                                                                                         | Yes: by stage, and custom funnels of 2 to 10 steps                                                                   |
| Custom events         | [Yes, with custom dimensions][ga-dims]                                                                | Yes, each with up to 16 fields                                                                                       |
| Purchases             | [Yes, with optional server-side receipt validation][ga-types]                                         | Yes, with no receipt validation                                                                                      |
| Ad revenue            | [Yes, including impression-level ad revenue][ga-retention]                                            | Yes, as a field on ad events                                                                                         |
| Errors                | [Error rates and messages; stack traces kept for the first month][ga-retention]                       | Error groups with stack traces, versions and regressions. Rust panics can be reported; native crashes are not caught |
| Remote config         | [Yes][ga-aiq]                                                                                         | Yes, with rules by audience and gradual rollout                                                                      |
| A/B tests             | [Yes][ga-aiq]                                                                                         | Yes, up to 10 at once per game, each with a written verdict                                                          |
| Raw data export       | [PipelineIQ, from $499 a month: S3 or Google Cloud Storage, a managed BigQuery warehouse][ga-pricing] | Free: an API, CSV and NDJSON downloads, and a daily export to your own bucket                                        |
| Alerts                | Not stated on their site                                                                              | Yes: thresholds, changes, anomalies, silence, new and returning errors, experiment results                           |
| Scheduled reports     | [AnalyticsIQ Pro][ga-pro]                                                                             | Yes, by email, Slack, Discord or webhook                                                                             |
| AI assistant          | [An AI agent, listed on their pricing page with message caps][ga-pricing]                             | Yes, on Workers AI in your own account, with daily limits you set                                                    |
| MCP server            | [MCP Access, $149 a month, or included in PipelineIQ][ga-mcp]                                         | Yes, free, with {{fact:mcp_tools}} tools                                                                             |
| Status page           | [Linked from their home page][ga-home]                                                                | Each deployment has its own, off until you switch it on                                                              |
| Self-hosting          | No. [Only an MCP wrapper is self-hosted, and it reads their API][ga-mcp-self]                         | Yes: your Cloudflare account, or your own machines with celld                                                        |
| Where data is stored  | [AWS and Google Cloud in the United States][ga-privacy]                                               | Your Cloudflare account, or your own machines and bucket with celld                                                  |
| Free plan             | [$0, no MAU cap stated, no card][ga-pricing]                                                          | No Maywind plan: the code is free to run. Cloudflare's own plan limits apply                                         |
| How long data is kept | [Tiered by age; older data loses some metrics and filters][ga-retention]                              | You choose per game: 7 to 3650 days, or forever                                                                      |
| Certifications        | [ISO 27001, SOC 2 Type II, kidSAFE COPPA, ePrivacy seal][ga-trust]                                    | None                                                                                                                 |
| Market intelligence   | [MarketIQ, $499 a month][ga-pricing]                                                                  | No                                                                                                                   |

## Prices at three sizes

GameAnalytics doesn't price by daily active installs. Its plans are AnalyticsIQ Free ($0), AnalyticsIQ Pro ($49 a
month), PipelineIQ (from $499 a month, through their sales team), MarketIQ ($499 a month) and MCP Access ($149 a month)
([pricing][ga-pricing], [MCP][ga-mcp]). No install or event limit is stated for any plan.

| Daily active installs | GameAnalytics, per month                                        | Maywind                               |
| --------------------- | --------------------------------------------------------------- | ------------------------------------- |
| About 1,000           | $0 on Free; $49 for Pro features                                | Free to self-host; you pay Cloudflare |
| About 10,000          | The same: no cap is published                                   | Free to self-host; you pay Cloudflare |
| About 100,000         | The same; raw export or a warehouse needs PipelineIQ, from $499 | Free to self-host; you pay Cloudflare |

Maywind has no licence fee and no plan. Cloudflare bills your account for the Worker, the database and the storage it
uses. [Pricing](/pricing/) estimates that bill for games with up to 10,000 people playing a day, from measurements.

## Data ownership and privacy

**GameAnalytics.** For player data, the game studio is the controller and GameAnalytics the processor. Their SDK sends
device information, a random identifier, an approximate location (country, region and city) and game events.
GameAnalytics uses the IP address to estimate location and keeps it shortened for up to 30 days. The platform runs on
AWS and the warehouse on Google Cloud, both in the United States ([privacy notice][ga-privacy]). You can set
collection to all, sessions only or off, or filter it by build, SDK version or category
([collection settings][ga-collection]). Their trust page lists an EU data processing addendum and ISO 27001, SOC 2
Type II and kidSAFE certifications ([trust][ga-trust]). Their SLA gives fee credits below 99.9% monthly availability,
with support on weekdays, 9:00 to 17:00 CET ([SLA][ga-sla]).

**Maywind.** The data is in your Cloudflare account, or on your own machines with celld, and no one else has a copy.
Each install gets a random id that is not tied to a device or a person. Maywind stores no IP addresses and no user
agents, only a two-letter country code. Players can opt out from inside your game, and you can erase one install's data
from the admin. Maywind holds no certifications, and there is no SLA: you run it.

## Where GameAnalytics is the better choice

- **Engines.** It has SDKs for Unity, Unreal, Roblox, Flutter, GameMaker and more. Maywind has none of these
  ([SDKs][ga-sdks]).
- **Market intelligence.** MarketIQ gives store intelligence, ad insights and benchmarks. Maywind has nothing like it
  ([pricing][ga-pricing]).
- **Certifications and an SLA.** ISO 27001, SOC 2 Type II and kidSAFE, and an SLA with credits ([trust][ga-trust],
  [SLA][ga-sla]).
- **Integrations.** It names AppsFlyer, Adjust, Singular, AdMob, AppLovin MAX and ironSource ([home page][ga-home]).
- **Receipt validation** for purchases ([event types][ga-types]).
- **No operations.** They run it. With Maywind you deploy it, update it and watch it.

## Moving from GameAnalytics

The event types are close. Their manual events map to Maywind's SDK calls like this ([event types][ga-types]):

| GameAnalytics event                      | Maywind                                                                                        |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Progression (start, fail, complete)      | `progress(stage, "start" \| "fail" \| "complete", score)`                                      |
| Design                                   | `design(name, value)`                                                                          |
| Business                                 | `purchase(item, amount, currency)`                                                             |
| Resource                                 | `earn(currency, amount, source)` and `spend(currency, amount, sink)`                           |
| Ad                                       | `ad(placement, "show" \| "click" \| "reward" \| "fail", fields)`                               |
| Error                                    | `error(message, severity, fields, detail)`                                                     |
| Session start and end                    | Sent by the SDK                                                                                |
| Performance (frame rate, memory)         | Measured by the SDK in browsers; `memory_mb` from the native SDKs; boot time from `playable()` |
| Impression (impression-level ad revenue) | No equivalent: send revenue as a field of `ad`                                                 |

**History.** Maywind has no importer, and it accepts events up to 30 days old, so past data stays where it is. On
GameAnalytics, data export and the warehouse need PipelineIQ, and warehouse event tables keep up to 30 days
([pricing][ga-pricing], [retention][ga-retention]). Their site doesn't say whether older data can be exported.

**Steps.**

1. Deploy Maywind ([self-hosting](/docs/self-hosting/)) and add your game.
2. Ship a build that sends to both for a while, so you can compare the numbers.
3. Check the default rate limit: 5000 requests per 10 seconds per game key, set in `wrangler.jsonc`.
4. Remove the GameAnalytics SDK when you trust the new numbers.

[ga-home]: https://www.gameanalytics.com/
[ga-pricing]: https://www.gameanalytics.com/pricing
[ga-mcp]: https://www.gameanalytics.com/mcp-server
[ga-trust]: https://gameanalytics.com/trust
[ga-privacy]: https://www.gameanalytics.com/trust/privacy-notice
[ga-sdks]: https://docs.gameanalytics.com/event-tracking-and-integrations/sdks-and-collection-api/sdks-overview
[ga-aiq]: https://docs.gameanalytics.com/products-and-features/analytics-iq/overview
[ga-pro]: https://docs.gameanalytics.com/products-and-features/iq-pro-features
[ga-dims]: https://docs.gameanalytics.com/event-tracking-and-integrations/advanced-tracking/custom-dimensions
[ga-retention]: https://docs.gameanalytics.com/event-tracking-and-integrations/data-retention-and-limits/data-retention-practices
[ga-collection]: https://docs.gameanalytics.com/event-tracking-and-integrations/event-collection-settings
[ga-mcp-self]: https://docs.gameanalytics.com/ai-tools/ga-mcp-self-hosted
[ga-sla]: https://docs.gameanalytics.com/settings-and-billing/service-level-agreement
[ga-types]: https://docs.gameanalytics.com/events-metrics-and-filtering/event-types/event-types-introduction
