---

title: Maywind and Firebase
description: Maywind and Google's Firebase (Analytics, Crashlytics, Remote Config, A/B Testing) side by side: features, prices, data, and how to move.
section: Resources
order: 2
checked: 2026-12-08
sources:

- https://firebase.google.com/docs/analytics
- https://firebase.google.com/docs/analytics/events
- https://firebase.google.com/docs/analytics/measure-ecommerce
- https://firebase.google.com/docs/analytics/measure-ad-revenue
- https://firebase.google.com/docs/analytics/configure-data-collection
- https://firebase.google.com/docs/unity/setup
- https://firebase.google.com/docs/crashlytics
- https://firebase.google.com/docs/remote-config
- https://firebase.google.com/docs/ai-assistance/mcp-server
- https://firebase.google.com/pricing
- https://firebase.google.com/support/privacy
- https://status.firebase.google.com
- https://support.google.com/analytics/answer/9358801
- https://support.google.com/analytics/answer/6004245
- https://support.google.com/analytics/answer/7667196

---

Every claim about Firebase on this page links to Google's own pages (firebase.google.com, and Google's Analytics help)
and was checked on 8 December 2026. Prices and features change, so follow the links before you decide. "Not stated on
their site" means we didn't find it on their pages. "Not confirmed" means we couldn't load the page that would say it;
it doesn't mean Firebase lacks it.

## What each product is for

**Firebase** is Google's app development platform. For game analytics, the parts that matter are Google Analytics for
Firebase (app measurement with up to 500 distinct events, audiences and BigQuery export), Crashlytics (crash
reports), Remote Config, A/B Testing and Cloud Messaging ([Analytics][fb-analytics]). It is analytics for any app, not
for games in particular, and it comes with a wider backend.

**Maywind** is game analytics, remote config and A/B tests that you run yourself: one Cloudflare Worker with a D1
database, in your own Cloudflare account or on your own machines with celld. It is source-available under the
FSL-1.1-MIT licence. It has SDKs for the web (TypeScript), Rust, Swift, Godot and C and C++.

## Features

| Feature               | Firebase                                                                                                                                     | Maywind                                                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Web, iOS and Android  | [Yes][fb-analytics]                                                                                                                          | Web SDK in TypeScript; Swift for iOS; Rust, C and C++, Godot, and Capacitor builds of the web SDK for both           |
| Unity                 | [Yes on iOS and Android; the desktop beta is for development and leaves out Analytics and Crashlytics][fb-unity]                             | No SDK                                                                                                               |
| C and C++             | [Yes][fb-analytics]                                                                                                                          | Yes                                                                                                                  |
| Unreal, Godot, Rust   | Not stated on their site                                                                                                                     | No Unreal plugin; Godot 4.2 and newer; Rust                                                                          |
| Dashboards            | [Yes, in the Firebase console][fb-analytics]                                                                                                 | {{fact:dashboard_count}} built-in dashboards, and custom ones from {{fact:metric_count}} metrics                     |
| Retention and cohorts | Not confirmed                                                                                                                                | Day 1, 3, 7 and 30, a cohort heatmap, and retention from any start event to any return event                         |
| Funnels               | Not confirmed                                                                                                                                | Yes: by stage, and custom funnels of 2 to 10 steps                                                                   |
| Custom events         | [Yes, up to 500 distinct names, no limit on volume][fb-events]                                                                               | Yes, each with up to 16 fields                                                                                       |
| Purchases             | [Yes: a `purchase` event, and in-app purchases reported automatically][fb-ecommerce]                                                         | Yes, with no receipt validation                                                                                      |
| Ad revenue            | [Yes, from `ad_impression` events][fb-ads]                                                                                                   | Yes, as a field on ad events                                                                                         |
| Errors and crashes    | [Crashlytics: grouped crash reports with alerts, on Apple, Android, NDK, Unity and more][fb-crashlytics]                                     | Error groups with stack traces, versions and regressions. Rust panics can be reported; native crashes are not caught |
| Remote config         | [Yes][fb-rc]                                                                                                                                 | Yes, with rules by audience and gradual rollout                                                                      |
| A/B tests             | [Yes, up to 24 experiments and rollouts together][fb-rc]                                                                                     | Yes, up to 10 at once per game, each with a written verdict                                                          |
| Raw data export       | [BigQuery export; 1 million events a day on standard properties; streaming costs $0.05 per GB plus BigQuery][fb-bq]                          | Free: an API, CSV and NDJSON downloads, and a daily export to your own bucket                                        |
| Alerts                | [Crashlytics alerts][fb-crashlytics]; metric alerts not stated on their site                                                                 | Yes: thresholds, changes, anomalies, silence, new and returning errors, experiment results                           |
| Scheduled reports     | Not stated on their site                                                                                                                     | Yes, by email, Slack, Discord or webhook                                                                             |
| AI assistant          | Not stated on their site for analytics                                                                                                       | Yes, on Workers AI in your own account, with daily limits you set                                                    |
| MCP server            | [A local MCP server for Firebase projects; analytics queries are not listed][fb-mcp]                                                         | Yes, free, with {{fact:mcp_tools}} tools over your game's numbers                                                    |
| Status page           | [Yes][fb-status]                                                                                                                             | Each deployment has its own, off until you switch it on                                                              |
| Self-hosting          | Not stated on their site                                                                                                                     | Yes: your Cloudflare account, or your own machines with celld                                                        |
| Where data is stored  | [Crashlytics may process data anywhere][fb-privacy]; [Analytics names no locations][ga-ip]                                                   | Your Cloudflare account, or your own machines and bucket with celld                                                  |
| Free plan             | [Analytics, A/B Testing, Cloud Messaging and mobile Crashlytics cost nothing; Remote Config is free up to 100,000 fetches a day][fb-pricing] | No Maywind plan: the code is free to run. Cloudflare's own plan limits apply                                         |
| How long data is kept | [Analytics event data: 2 or 14 months on standard properties][ga-retention]; [Crashlytics traces: 90 days][fb-privacy]                       | You choose per game: 7 to 3650 days, or forever                                                                      |
| Certifications        | [ISO 27001 and SOC 1, 2 and 3][fb-privacy]                                                                                                   | None                                                                                                                 |

## Prices at three sizes

Analytics, A/B Testing, Cloud Messaging and Crashlytics for mobile apps cost nothing, and the pricing page states no
limit for them. Remote Config is free up to 100,000 fetches a day per project. On the Blaze plan, from 1 September
2026, each fetch above that costs $0.000006, and above 10 million a day $0.000001 ([pricing][fb-pricing]). BigQuery
export has its own costs ([export][fb-bq]).

**Our assumption, not Firebase's:** one Remote Config fetch per daily active install per day.

| Daily active installs | Firebase, per month                                     | Maywind                               |
| --------------------- | ------------------------------------------------------- | ------------------------------------- |
| About 1,000           | $0 (about 1,000 fetches a day)                          | Free to self-host; you pay Cloudflare |
| About 10,000          | $0 (about 10,000 fetches a day)                         | Free to self-host; you pay Cloudflare |
| About 100,000         | $0: about 100,000 fetches a day, right at the free line | Free to self-host; you pay Cloudflare |

At 100,000 daily active installs, a game that fetches 5 times a day per install would pay about $72 a month by our
arithmetic: 400,000 extra fetches a day at $0.000006, for 30 days. None of these figures include BigQuery or other
Google Cloud charges.

Maywind has no licence fee and no plan. Cloudflare bills your account for the Worker, the database and the storage it
uses. [Pricing](/pricing/) estimates that bill for games with up to 10,000 people playing a day, from measurements.

## Data ownership and privacy

**Firebase.** The customer is generally the controller and Google generally the processor ([privacy][fb-privacy]).
Analytics collects an app-instance identifier, device information and the IP address, and advertising identifiers when
ad features are used. Google says it does not log or store IP addresses ([Google's help][ga-ip]). Crashlytics collects
installation ids, the device model and the OS version ([privacy][fb-privacy]). You can keep collection off until a
player consents, use consent mode, turn off IDFV collection and leave out IDFA
([data collection][fb-consent]). Google lists ISO 27001 and SOC 1, 2 and 3 for all Firebase services, and the EU-US,
Swiss-US and UK data privacy frameworks ([privacy][fb-privacy]).

**Maywind.** The data is in your Cloudflare account, or on your own machines with celld, and no one else has a copy.
Each install gets a random id that is not tied to a device or a person. Maywind stores no IP addresses, no user agents
and no advertising ids, only a two-letter country code. Players can opt out from inside your game, and you can erase
one install's data from the admin. Maywind holds no certifications.

## Where Firebase is the better choice

- **No cost at scale for analytics.** Analytics, A/B Testing and mobile Crashlytics are free with no stated volume
  limit ([pricing][fb-pricing]). You run no servers.
- **Crash reporting.** Crashlytics reports crashes on mobile, NDK crashes included, with alerts. Maywind does not catch native crashes
  ([Crashlytics][fb-crashlytics]).
- **Unity.** A first-party Unity SDK for iOS and Android ([Unity setup][fb-unity]).
- **Google's ecosystem.** BigQuery, AdMob, Cloud Messaging and Google Ads, and a wider backend (Auth, Firestore).
- **Certifications** across all Firebase services ([privacy][fb-privacy]).

## Moving from Firebase

Firebase events are names with parameters, up to 500 distinct names ([events][fb-events]). In Maywind, a custom event
is `design(name, value)` with up to 16 fields, so most events move one to one. Purchases become `purchase(item, amount,
currency)`, ad impressions become `ad(placement, "show", fields)` with revenue as a field, and level events become
`progress(stage, "start" | "fail" | "complete", score)`. Remote Config keys become Maywind config keys, read with
`config(key, fallback)`.

**History.** Maywind has no importer, and it accepts events up to 30 days old, so past data stays where it is.
Firebase's BigQuery export starts when you link it and doesn't go back before that. Standard properties export up to 1
million events a day ([export][fb-bq]), and Analytics keeps event data for 2 or 14 months ([retention][ga-retention]).
If you want your history, link BigQuery export before you switch.

**Steps.**

1. Deploy Maywind ([self-hosting](/docs/self-hosting/)) and add your game.
2. Ship a build that sends to both for a while, so you can compare the numbers.
3. Check the default rate limit: 5000 requests per 10 seconds per game key, set in `wrangler.jsonc`.
4. Keep Crashlytics if you need native crash reports; Maywind doesn't replace it.
5. Remove the Firebase Analytics SDK when you trust the new numbers.

[fb-analytics]: https://firebase.google.com/docs/analytics
[fb-events]: https://firebase.google.com/docs/analytics/events
[fb-ecommerce]: https://firebase.google.com/docs/analytics/measure-ecommerce
[fb-ads]: https://firebase.google.com/docs/analytics/measure-ad-revenue
[fb-consent]: https://firebase.google.com/docs/analytics/configure-data-collection
[fb-unity]: https://firebase.google.com/docs/unity/setup
[fb-crashlytics]: https://firebase.google.com/docs/crashlytics
[fb-rc]: https://firebase.google.com/docs/remote-config
[fb-mcp]: https://firebase.google.com/docs/ai-assistance/mcp-server
[fb-pricing]: https://firebase.google.com/pricing
[fb-privacy]: https://firebase.google.com/support/privacy
[fb-status]: https://status.firebase.google.com
[fb-bq]: https://support.google.com/analytics/answer/9358801
[ga-ip]: https://support.google.com/analytics/answer/6004245
[ga-retention]: https://support.google.com/analytics/answer/7667196
