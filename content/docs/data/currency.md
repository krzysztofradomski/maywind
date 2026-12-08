---

title: Reporting currency
description: Show all revenue in one currency, converted at the European Central Bank's rate for each purchase's day, or keep each currency separate.
section: Data
order: 5
---

The **reporting currency** is the one currency a deployment's revenue is shown in, when set. Unset, revenue stays in each
currency and is never added across currencies.

## Set it

**Settings → Reporting currency** picks one from the euro and the currencies the European Central Bank (ECB) publishes a daily
rate for. In the API:

```
PUT /api/settings/currency   { "currency": "USD" }
```

Send `null` to keep each currency separate. It needs the `manage_team` permission.

## What changes

Every purchase is converted at the ECB's rate for its day, or the latest one before it on weekends and holidays. Then these
are all in that currency:

- revenue, ARPDAU, ARPPU and revenue per install
- best sellers and spend per paying install
- the summary and A/B test results
- alerts and reports
- the MCP report
- the [Portfolio's](/docs/analysis/portfolio/) revenue and Total, which becomes one sum

## What does not change

- **A purchase in a currency the ECB does not publish** is left out, and the result's note names the currency.
- **The raw events API, the downloads and the bucket export** are never converted. Each event keeps its own `currency` and
  `value`.
- **Some revenue stays unconverted:** the revenue ranking of a breakdown by event field, and a segment's "spent" rule.
- Without a reporting currency, an A/B test's revenue counts only the game's main currency: its most frequent purchase currency
  over the last 120 days. It never adds currencies.

## How rates arrive

Setting it fetches the ECB's last 90 days of rates at once. The `fx` job then fetches the day's rates at 16:30 UTC. These are
plain downloads of the ECB's public files. They send nothing about your games or players.

Unset, nothing is fetched.
