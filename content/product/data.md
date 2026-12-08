---

title: Data and API
description: Your data is yours. Read it through the REST API, download it as CSV or NDJSON, or have it written to your own bucket every day.
section: Product
order: 4
---

Maywind keeps no walls around your data. Read it live, download it, or have it land in your own bucket for a warehouse.

## What you get

- **A REST API.** The Metrics API reads game metrics and the Organisation API manages members and tokens. Both are free
  on every deployment. `GET /api/openapi.json` returns the reference without signing in, and the
  [API docs](/docs/api/) are built from the same route table that checks access.
- **Raw events API.** Page through a game's events and installs, up to 92 days at a time.
- **Downloads.** The Data page saves any range of events as CSV for a spreadsheet or NDJSON for a warehouse.
- **A daily bucket export.** Every day at 02:00 UTC the previous day's events and new installs are written to your own
  bucket as gzipped NDJSON. The target can be R2 (through a binding), or any S3-compatible store such as S3, R2's S3
  API or Google Cloud Storage.
- **Recipes** for BigQuery, DuckDB, ClickHouse and Metabase on those files, in the
  [data guide]({{fact:repository}}/blob/main/doc/data.md).
- **Retention and erasure.** Choose how long each game keeps its events (7 to 3650 days, or forever), and erase one
  install's data on request.
- **A reporting currency.** Show all revenue in one currency, converted at the European Central Bank's daily rate. Raw
  data is never converted.

```bash
curl 'https://your-maywind.example/api/games/GAME_ID/metrics/dau?from=2026-12-01&to=2026-12-04' \
  --header 'Authorization: Bearer mw_…'
```

## How it works

An API token has a role (viewer, editor, admin or owner), a list of games, an optional expiry, and a switch for writes.
It is shown once and stored only as a SHA-256 hash. It never has more access than the member who made it.

## Keep reading

- [REST API reference](/docs/api/) and [event format](/docs/events/)
- [Integrations](/integrations/): data tools
- [Trust](/trust/): retention and erasure
