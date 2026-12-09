---

title: Exports
description: Download a range of events as CSV or NDJSON, or have Maywind write each day's events and installs to your own R2, S3 or Google Cloud Storage bucket.
section: Data
order: 2
---

An **export** is a game's events and installs written out of Maywind. There are two ways: a download, and a daily write to your
bucket.

## Download

The **Data** page downloads any range of a game's events as:

- **CSV**, for a spreadsheet. The event's `fields` come as one JSON column.
- **NDJSON**, for a warehouse.

The browser pages through the [raw events API](/docs/data/raw-events/) and writes the file itself, 2,000 events a request. That
size was chosen to keep each request within Workers Free's 10 ms of CPU, and has not been measured there. The download works on
the Free plan.

## The daily bucket export

Every day at 02:00 UTC, the `export` job writes each selected game's events of the day before, and the installs first seen that
day, to your own bucket as gzipped NDJSON:

```
<prefix>/<game>/events/YYYY/MM/DD-0001.ndjson.gz
<prefix>/<game>/installs/YYYY/MM/DD-0001.ndjson.gz
```

A file holds at most 50,000 events. A bigger day has `-0002`, `-0003` and so on. The installs files are each day's new installs,
so together they are the install log. The fields, and recipes for BigQuery, DuckDB, ClickHouse and Metabase, are in
[Warehouse recipes](/docs/data/warehouse/).

### Which stores work

- **Cloudflare R2**, through a binding in the same account, or through its S3 API
- **Amazon S3**
- **Google Cloud Storage**, through its S3-compatible XML API with an HMAC key
- **Any S3-compatible store** on a public https address, such as MinIO

### Set it up

1. Make a bucket, and a key that can write to it: an R2 API token with Object Read & Write, an AWS IAM user, or a Google Cloud
   Storage HMAC key.
2. Put the key in the Worker's secrets. They are never saved in Settings:

   ```bash
   pnpm exec wrangler secret put EXPORT_S3_KEY_ID
   pnpm exec wrangler secret put EXPORT_S3_SECRET
   ```

   On celld, set both in the environment of `pnpm run deploy:celld`. See [celld](/docs/self-hosting/celld/).

3. In **Settings → Data**, choose the target and fill in the bucket. For an S3-compatible store, give:
   - the **endpoint**, the store's https origin: `https://s3.eu-west-1.amazonaws.com`,
     `https://<account id>.r2.cloudflarestorage.com` or `https://storage.googleapis.com`
   - the **bucket**
   - the **region**: `auto` for R2 and Google Cloud Storage
   - a **prefix**, and the games to export (every game by default)

   To use R2 through a binding instead, make the bucket, uncomment the `r2_buckets` block in `wrangler.jsonc`, deploy again,
   and choose R2:

   ```bash
   pnpm exec wrangler r2 bucket create maywind-exports
   ```

4. Press **Test**. It writes `<prefix>/.maywind-test` and deletes it, and says what to fix when it cannot.

Settings → Data shows the last run: the day, the files written, and the error with what to do about it. A day may take several
runs. Each run writes at most 10 files for one game; a game that isn't done gets another turn after the other games, so one
big game never holds up the rest.

## Limits

- The bucket export needs Workers Paid beyond small games. Workers Free allows 10 ms of CPU per invocation, and gzipping a
  page of 10,000 events can exceed it. The browser download works on Free.
- Events that arrive for a day after its export ran are not exported. A phone that was offline sends them late. The Data
  page's download covers them.
- A day whose export failed is tried again by the next day's run, before that day, for up to 7 days. After that it is given up:
  the last run in Settings → Data names the day, and the Data page's download covers it.
- Export first if you set a retention period. The export runs the day after, long before any retention period. See
  [Retention and erasure](/docs/data/retention/).
- Events already exported are yours to delete in your bucket. [Erasing an install](/docs/data/retention/) does not reach it.
