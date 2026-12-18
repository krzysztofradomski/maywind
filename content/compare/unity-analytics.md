---

title: Maywind and Unity Analytics
description: Maywind and Unity Analytics side by side: features, prices at three sizes, data ownership, when Unity fits better, and how to move.
section: Resources
order: 3
checked: 2026-12-08
sources:

- https://docs.unity.com/ugs/manual/analytics/manual/overview
- https://docs.unity.com/en-us/analytics/faq
- https://docs.unity.com/en-us/analytics/dashboards/dashboards
- https://docs.unity.com/en-us/analytics/funnels
- https://docs.unity.com/en-us/analytics/events/standard-events
- https://docs.unity.com/en-us/cloud-diagnostics
- https://docs.unity.com/en-us/game-overrides/ab-testing
- https://docs.unity.com/en-us/analytics/pricing-and-billing/pricing
- https://docs.unity.com/en-us/analytics/pricing-and-billing/mau-based-pricing
- https://docs.unity.com/en-us/analytics/privacy-and-consent/privacy-overview
- https://docs.unity.com/en-us/analytics/privacy-and-consent/manage-data-privacy
- https://status.unity.com

---

Every claim about Unity Analytics on this page links to Unity's own documentation and was checked on 8 December 2026.
Prices and features change, so follow the links before you decide. "Not stated on their site" means we didn't find it
on their pages. "Not confirmed" means we couldn't read the page that would say it; it doesn't mean Unity lacks it.

## What each product is for

**Unity Analytics** is Unity's analytics service, part of Unity Gaming Services. It has core metrics, dashboards,
funnels, A/B tests through Game Overrides, push notifications and Audiences for segments. It is built around the Unity
SDK package, with a REST API for sources outside Unity ([overview][u-overview]).

**Maywind** is game analytics, remote config and A/B tests that you run yourself: one Cloudflare Worker with a D1
database, in your own Cloudflare account or on your own machines with celld. It is source-available under the
FSL-1.1-MIT licence. It has SDKs for the web (TypeScript), Rust, Swift, Godot and C and C++.

## Features

| Feature                            | Unity Analytics                                                                                             | Maywind                                                                                                              |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Unity                              | [Yes: iOS, Android, Windows, Linux, Mac and WebGL; Unity 2021.3 and newer][u-faq]                           | No SDK                                                                                                               |
| Web, iOS and Android outside Unity | [Through the REST API][u-faq]; no standalone web SDK stated                                                 | Web SDK in TypeScript; Swift for iOS; Rust, C and C++, Godot, and Capacitor builds of the web SDK for both           |
| Unreal, Godot, C and C++, Rust     | Not stated on their site; [the REST API][u-faq]                                                             | No Unreal plugin; Godot 4.2 and newer; C and C++; Rust                                                               |
| Dashboards                         | [Three built-in (game performance, retention, revenue), plus custom dashboards][u-dash]                     | {{fact:dashboard_count}} built-in dashboards, and custom ones from {{fact:metric_count}} metrics                     |
| Retention and cohorts              | [A retention dashboard][u-dash]; cohort reports not stated on their site                                    | Day 1, 3, 7 and 30, a cohort heatmap, and retention from any start event to any return event                         |
| Funnels                            | [Yes][u-funnels]                                                                                            | Yes: by stage, and custom funnels of 2 to 10 steps                                                                   |
| Custom events                      | [Yes; they advise at most 500 custom events per MAU][u-faq]                                                 | Yes, each with up to 16 fields                                                                                       |
| Purchases                          | [`transaction` and `transactionFailed` events][u-events]                                                    | Yes, with no receipt validation                                                                                      |
| Ad revenue                         | [An `adImpression` event][u-events]; its revenue fields not confirmed                                       | Yes, as a field on ad events                                                                                         |
| Errors and crashes                 | [A separate product, Cloud Diagnostics, now replaced by a newer Diagnostics in Unity 6.2 and later][u-diag] | Error groups with stack traces, versions and regressions. Rust panics can be reported; native crashes are not caught |
| Remote config                      | [Game Overrides serve config values][u-ab]; their Remote Config page not confirmed                          | Yes, with rules by audience and gradual rollout                                                                      |
| A/B tests                          | [Game Overrides, with significance tracking][u-ab]                                                          | Yes, up to 10 at once per game, each with a written verdict                                                          |
| Raw data export                    | [Snowflake access to raw data; dashboards export as PNG or CSV][u-faq]. Price not stated on their site      | Free: an API, CSV and NDJSON downloads, and a daily export to your own bucket                                        |
| Alerts                             | Not stated on their site                                                                                    | Yes: thresholds, changes, anomalies, silence, new and returning errors, experiment results                           |
| Scheduled reports                  | Not stated on their site                                                                                    | Yes, by email, Slack, Discord or webhook                                                                             |
| AI assistant                       | Not stated on their site                                                                                    | Yes, on Workers AI in your own account, with daily limits you set                                                    |
| MCP server                         | Not stated on their site                                                                                    | Yes, free, with {{fact:mcp_tools}} tools                                                                             |
| Status page                        | [Yes, with Analytics listed][u-status]                                                                      | Each deployment has its own, off until you switch it on                                                              |
| Self-hosting                       | Not stated on their site                                                                                    | Yes: your Cloudflare account, or your own machines with celld                                                        |
| Where data is stored               | Not stated on their site ([privacy overview][u-privacy])                                                    | Your Cloudflare account, or your own machines and bucket with celld                                                  |
| Free plan                          | [50,000 MAU a month][u-pricing]                                                                             | No Maywind plan: the code is free to run. Cloudflare's own plan limits apply                                         |
| How long data is kept              | [Raw events 13 months; metric data until deletion][u-faq]                                                   | You choose per game: 7 to 3650 days, or forever                                                                      |
| Certifications                     | Not stated on their site                                                                                    | None                                                                                                                 |

## Prices at three sizes

Unity prices by monthly active users (MAU): free up to 50,000, then $0.00360 per MAU from 50,001 to 150,000, $0.00315
from 150,001 to 500,000, $0.00293 up to 1 million, and $0.00225 up to 5 million. Above that, you ask Unity
([MAU pricing][u-mau]). The page doesn't say whether a band's rate applies to every MAU or only to those in that band.

**Our assumption, not Unity's:** MAU = 3 × daily active installs. Unity doesn't publish a conversion.

| Daily active installs       | Unity Analytics, per month                                                                               | Maywind                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| About 1,000 (3,000 MAU)     | $0                                                                                                       | Free to self-host; you pay Cloudflare |
| About 10,000 (30,000 MAU)   | $0                                                                                                       | Free to self-host; you pay Cloudflare |
| About 100,000 (300,000 MAU) | About $833 if each band is charged at its own rate; about $945 if the whole count is charged at $0.00315 | Free to self-host; you pay Cloudflare |

The 100,000 figures are our arithmetic from their rates: 100,000 × $0.00360 + 150,000 × $0.00315, or 300,000 ×
$0.00315.

Maywind has no licence fee and no plan. Cloudflare bills your account for the Worker, the database and the storage it
uses. [Pricing](/pricing/) estimates that bill for games with up to 10,000 people playing a day, from measurements.

## Data ownership and privacy

**Unity Analytics.** Under GDPR, Unity is the processor and the developer the controller, with limited exceptions. By
default it collects the IP address, an installation id, a user id, the Authentication player id when there is one,
and the IDFV. Personal data is kept 13 months by default, less on request. Access requests have no built-in support,
and the page names no data location ([privacy overview][u-privacy]). The SDK starts without collecting until you start
it, with a consent API in Unity 6.2 and later, and a call that deletes one player's data
([managing privacy][u-consent]).

**Maywind.** The data is in your Cloudflare account, or on your own machines with celld, and no one else has a copy.
Each install gets a random id that is not tied to a device or a person. Maywind stores no IP addresses, no user agents
and no device ids, only a two-letter country code. Players can opt out from inside your game, and you can erase one
install's data from the admin. Maywind holds no certifications.

## Where Unity Analytics is the better choice

- **You build in Unity.** It is Unity's own package, and works with Game Overrides, Audiences, push notifications and
  the rest of Unity Gaming Services ([overview][u-overview]). Maywind has no Unity SDK.
- **A large free plan.** 50,000 MAU a month at no cost, and no servers to run ([pricing][u-pricing]).
- **Snowflake access** to raw data ([FAQ][u-faq]).
- **A public status page** and processor terms ([status][u-status], [privacy overview][u-privacy]).

## Moving from Unity Analytics

**Maywind has no Unity SDK.** A Unity game would need its own client for Maywind's documented
[event format](/docs/events/), and no one has written or tested one. If you are staying on Unity, stay with a tool that
supports it. If you are moving a game to Godot, the web or a native engine, the rest of this section applies.

Unity's standard events map to Maywind's calls ([standard events][u-events]):

| Unity Analytics                       | Maywind                                                  |
| ------------------------------------- | -------------------------------------------------------- |
| `transaction`                         | `purchase(item, amount, currency)`                       |
| `adImpression`                        | `ad(placement, "show", fields)`, with revenue as a field |
| Session events, such as `gameStarted` | Sent by the SDK                                          |
| Custom events with parameters         | `design(name, value)` with up to 16 fields               |

**History.** Maywind has no importer, and it accepts events up to 30 days old, so past data stays where it is. Unity
keeps raw events for 13 months and then deletes them. Raw data is reachable through Snowflake, and dashboards export as
PNG or CSV ([FAQ][u-faq]). Export what you want to keep before you switch.

**Steps.**

1. Deploy Maywind ([self-hosting](/docs/self-hosting/)) and add your game.
2. Ship a build with a Maywind SDK ([which SDK](/docs/sdks/)).
3. Check the default rate limit: 5000 requests per 10 seconds per game key, set in `wrangler.jsonc`.

[u-overview]: https://docs.unity.com/ugs/manual/analytics/manual/overview
[u-faq]: https://docs.unity.com/en-us/analytics/faq
[u-dash]: https://docs.unity.com/en-us/analytics/dashboards/dashboards
[u-funnels]: https://docs.unity.com/en-us/analytics/funnels
[u-events]: https://docs.unity.com/en-us/analytics/events/standard-events
[u-diag]: https://docs.unity.com/en-us/cloud-diagnostics
[u-ab]: https://docs.unity.com/en-us/game-overrides/ab-testing
[u-pricing]: https://docs.unity.com/en-us/analytics/pricing-and-billing/pricing
[u-mau]: https://docs.unity.com/en-us/analytics/pricing-and-billing/mau-based-pricing
[u-privacy]: https://docs.unity.com/en-us/analytics/privacy-and-consent/privacy-overview
[u-consent]: https://docs.unity.com/en-us/analytics/privacy-and-consent/manage-data-privacy
[u-status]: https://status.unity.com
