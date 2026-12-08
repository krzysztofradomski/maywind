---

title: Data
description: Your data is yours: read it through the API, download it, or have it written to your own bucket every day.
section: Data
order: 0
---

Your data is yours. Read it through the API, download it, or have it written to your own bucket every day. Maywind never
converts or aggregates it on the way out: each event keeps its own `currency` and `value`.

## In this section

- [x] [Raw events API](/docs/data/raw-events/): a game's events and installs, a page at a time
- [x] [Exports](/docs/data/exports/): the Data page's download, and the daily export to R2, S3 or Google Cloud Storage
- [x] [Warehouse recipes](/docs/data/warehouse/): the files and schema, with BigQuery, DuckDB, ClickHouse and Metabase
- [x] [Retention and erasure](/docs/data/retention/): how long events are kept, and erasing one install
- [x] [Reporting currency](/docs/data/currency/): one currency for revenue in the admin

## Which way out

| You want                                        | Use                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| A spreadsheet of a week's events                | The Data page, as CSV                                               |
| A script to read events as they come in         | The [raw events API](/docs/data/raw-events/)                        |
| Every day's events in a warehouse, with no work | The [daily export](/docs/data/exports/) to your bucket              |
| One number, charted                             | The [metrics API](/docs/api/) or [Explore](/docs/analysis/explore/) |

Every field of an event and an install is on the [Warehouse recipes](/docs/data/warehouse/) page.
