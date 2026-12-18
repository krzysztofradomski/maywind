---

title: From Maywind to DuckDB in five minutes
description: Pull a game's raw events out of Maywind with the API, or read the daily export from your bucket, and ask your own questions in DuckDB.
section: Resources
order: 8
---

Maywind's charts answer the questions it knows. For the others, take the events and ask in SQL. This guide gets the demo game
**Paper Kites** into [DuckDB](https://duckdb.org) two ways: a file pulled from the API, which needs nothing but a token, and the
daily export from your own bucket, which needs no work once it is set up.

You need an API token (see [Authentication and tokens](/docs/api-authentication/)), `curl`, `jq` and DuckDB.

## Way 1: pull a file

The [raw events API](/docs/data/raw-events/) returns a game's events a page at a time, with a cursor in `next`. This script follows
it until `next` is `null` and writes one JSON object per line:

```sh
#!/bin/sh
BASE="https://your-maywind.example"
GAME="GAME_ID"
TOKEN="mw_…"
FROM="2026-11-09"
TO="2026-12-08"

: > events.ndjson
after=""
while :; do
  page=$(curl -fsS "$BASE/api/games/$GAME/events?from=$FROM&to=$TO&limit=10000${after:+&after=$after}" \
    --header "Authorization: Bearer $TOKEN")
  printf '%s' "$page" | jq -c '.events[]' >> events.ndjson
  after=$(printf '%s' "$page" | jq -r '.next // empty')
  [ -z "$after" ] && break
done
wc -l events.ndjson
```

A few things in it are on purpose:

- `from` and `to` are required, and at most 92 days apart.
- A page can hold fewer than `limit` events, even none, while `next` is set. So the loop stops on `next`, not on an empty page.
- `printf '%s'` and not `echo`: some shells turn the `\n` inside a stack trace into a real line break, and `jq` then refuses it.

For the demo game's last 30 days it wrote 100,857 lines, which is the count the Overview gives as "events".

## Open it

```sql
CREATE VIEW events AS
SELECT * FROM read_ndjson(
  'events.ndjson',
  columns = {
    install: 'VARCHAR', session: 'VARCHAR', platform: 'VARCHAR', runtime: 'VARCHAR',
    version: 'VARCHAR', country: 'VARCHAR', type: 'VARCHAR', name: 'VARCHAR', status: 'VARCHAR',
    value: 'DOUBLE', item: 'VARCHAR', currency: 'VARCHAR', fields: 'JSON', detail: 'VARCHAR',
    ts: 'BIGINT', day: 'DATE'
  }
);
```

Naming the columns keeps the types the same whether or not a day has errors or custom fields. They are the fields listed under
[Warehouse recipes](/docs/data/warehouse/#event-schema).

## Ask

**What is in it?**

```sql
SELECT type, count(*) AS events FROM events GROUP BY ALL ORDER BY events DESC;
```

For Paper Kites: `perf` 30,040, `progress` 28,586, `resource` 12,721, `session_start` 8,780, `session_end` 8,780, `design` 6,506,
`ad` 4,852, `error` 455 and `business` 137.

**How many installs a day?**

```sql
SELECT day, count(DISTINCT install) AS active_installs
FROM events GROUP BY ALL ORDER BY day DESC LIMIT 5;
```

The most recent day, 2026-12-08, has 207, the same figure as the last point of the Engagement chart.

**Revenue by hero, from a field.** `fields` is JSON, and `->>` reads a key as text:

```sql
SELECT fields->>'hero' AS hero, round(sum(value), 2) AS revenue
FROM events WHERE type = 'business' GROUP BY ALL ORDER BY revenue DESC;
```

| hero | revenue |
| ---- | ------- |
| wren | 161.55  |
| kiya | 130.67  |
| tomo | 120.68  |
| oku  | 112.73  |

They add up to 525.63, which is the revenue the Overview shows for the period. Mixed currencies would not add up. The raw data is
never converted, so group by `currency` too if a game sells in more than one.

**Which stage fails most?**

```sql
SELECT name, count(*) AS fails
FROM events WHERE type = 'progress' AND status = 'fail'
GROUP BY ALL ORDER BY fails DESC LIMIT 3;
```

`level-06` has 1,114, then `level-12` with 237 and `level-11` with 229. This is more than the 937 fails in the stage funnel,
because the funnel counts only installs first seen in the period, and this counts every install's fails. Both are right. They
answer different questions.

## Way 2: the daily export

If you want it every day without a script, switch on the [bucket export](/docs/data/exports/). Every day at 02:00 UTC, Maywind
writes the day before as gzipped NDJSON to a bucket you own, in R2, S3 or Google Cloud Storage:

```
<prefix>/<game>/events/YYYY/MM/DD-0001.ndjson.gz
<prefix>/<game>/installs/YYYY/MM/DD-0001.ndjson.gz
```

DuckDB reads it from the bucket with `httpfs`. Make a secret for the store, here R2's S3-compatible endpoint, written without
`https://`:

```sql
INSTALL httpfs;
LOAD httpfs;

CREATE SECRET maywind (
  TYPE s3,
  KEY_ID 'your key id',
  SECRET 'your secret',
  REGION 'auto',
  ENDPOINT '<account id>.r2.cloudflarestorage.com',
  URL_STYLE 'path'
);
```

Then make the same view over the files, and every query above works unchanged:

```sql
CREATE VIEW events AS
SELECT * FROM read_ndjson(
  's3://my-bucket/PREFIX/GAME_ID/events/*/*/*.ndjson.gz',
  columns = {
    rid: 'BIGINT', install: 'VARCHAR', session: 'VARCHAR', platform: 'VARCHAR', runtime: 'VARCHAR',
    version: 'VARCHAR', country: 'VARCHAR', type: 'VARCHAR', name: 'VARCHAR', status: 'VARCHAR',
    value: 'DOUBLE', item: 'VARCHAR', currency: 'VARCHAR', fields: 'JSON', detail: 'VARCHAR',
    ts: 'BIGINT', day: 'DATE'
  }
);
```

For Amazon S3 itself, leave out `ENDPOINT` and `URL_STYLE`, and give the bucket's region.

The export has three differences from the API:

- **Events that arrive late are not in it.** A phone that was offline sends a day's events after the day was exported. The API,
  and the Data page's download, have them.
- **Each event has a `rid`,** its row number, which grows in arrival order. The API leaves it out.
- **There is a file of installs too.** `installs/` holds each day's new installs, with `first_day`, so together the files are
  the install log. Retention in SQL starts from there.

## Keep a copy you can query fast

Reading a bucket on every question is slow. Copy it into a DuckDB file once, and refresh it on a schedule after the export has
run, for example at 04:00 UTC:

```sql
ATTACH 'maywind.duckdb' AS warehouse;
CREATE OR REPLACE TABLE warehouse.events AS SELECT * FROM events;
```

[Warehouse recipes](/docs/data/warehouse/) has the same files for BigQuery and ClickHouse, and shows how to put Metabase on top of
that DuckDB file.

## Where this goes

- Day-1 retention by your own definition.
- Revenue per install by acquisition week.
- Joins with data that Maywind will never hold, such as marketing spend.

Keep personal data out of the events, and the warehouse will not have any either. See [Privacy and opt-out](/docs/privacy-and-opt-out/).
