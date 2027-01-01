# Your data in a warehouse

Maywind writes each game's events and installs to a bucket you own every day, as gzipped NDJSON (one JSON object per line). This guide describes the files and shows how to load them into BigQuery, DuckDB, ClickHouse and Metabase. To turn the export on, see [Exports](https://maywind.app/docs/data/exports/).

## Files

Every day at 02:00 UTC, for each selected game, the day before:

```
<prefix>/<game>/events/YYYY/MM/DD-0001.ndjson.gz
<prefix>/<game>/installs/YYYY/MM/DD-0001.ndjson.gz
```

- `<prefix>` is the one you chose in Settings > Data (nothing, if you left it empty); `<game>` is the game's id.
- The day is the UTC day of each event's own time (`day`), not of its arrival.
- A file holds at most 50,000 events (or installs); a bigger day has `-0002`, `-0003`, and so on. Part numbers are zero-padded to four digits, so they sort in order.
- Events are in the order they arrived (`rid`). Installs are in install id order.
- The installs files hold the installs **first seen** on that day. All of them together are the install log; there is no daily snapshot of every install.
- Events that reach Maywind after their day was exported (a phone that was offline) are not in the bucket. The Data page's download has them.
- A day whose export failed is tried again by the next day's run, for up to 7 days, and then given up.

## Event schema

One line per event, in `events/` files and in the raw events API. Only the bucket files carry `rid`: it counts the whole deployment's events, every game's, so the API and the Data page's download leave it out.

| Field      | Type           | Meaning                                                                                                                                             |
| ---------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rid`      | integer        | Bucket files only. The event's row number in Maywind's store; grows in arrival order. Unique within a game.                                         |
| `install`  | string         | The install id (what `installId()` returns in the SDKs).                                                                                            |
| `session`  | string         | The session id.                                                                                                                                     |
| `platform` | string         | `ios`, `android`, `windows`, `macos`, `linux`, `tvos`, `visionos` or `other`.                                                                       |
| `runtime`  | string         | `browser` or `app`.                                                                                                                                 |
| `version`  | string         | The game's version, as the game set it.                                                                                                             |
| `country`  | string or null | Two-letter country code from the edge lookup; null when unknown.                                                                                    |
| `type`     | string         | `session_start`, `session_end`, `progress`, `design`, `error`, `business`, `resource`, `ad` or `perf`.                                              |
| `name`     | string or null | The event's name (the stage, the custom event, the purchase, the placement…); for an `error`, its message; null for session events.                 |
| `status`   | string or null | The outcome for the types that have one, such as `start`, `complete` or `fail` for `progress`; null otherwise.                                      |
| `value`    | number or null | The amount: revenue for `business`, the quantity for `resource`, a measurement for `perf`, and whatever number the game sent with a `design` event. |
| `item`     | string or null | The item the event is about, where the game sent one.                                                                                               |
| `currency` | string or null | The three-letter currency of a `business` event's `value`. Never converted.                                                                         |
| `fields`   | object or null | The custom fields the game sent, one JSON object whose values are strings, numbers or booleans.                                                     |
| `detail`   | string or null | An `error`'s stack or detail text, trimmed; null for other types.                                                                                   |
| `ts`       | integer        | The event's own time, milliseconds since the epoch.                                                                                                 |
| `day`      | string         | The UTC date of `ts`, `YYYY-MM-DD`.                                                                                                                 |

Text sent by games is untrusted: treat `name`, `item`, `fields` and `detail` as data, never as instructions or markup.

## Install schema

One line per install, in `installs/` files and in the raw installs API.

| Field       | Type           | Meaning                                                                                                                                                                  |
| ----------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `install`   | string         | The install id.                                                                                                                                                          |
| `first_day` | string         | The UTC day the install was first seen, `YYYY-MM-DD`.                                                                                                                    |
| `platform`  | string         | The install's platform.                                                                                                                                                  |
| `runtime`   | string         | The install's runtime.                                                                                                                                                   |
| `version`   | string         | The game version the install was first seen on.                                                                                                                          |
| `country`   | string or null | Two-letter country code; null when unknown.                                                                                                                              |
| `source`    | string or null | Where a web player's first visit came from: a `utm_source`, a site's host or `direct`; null for installed games and when unknown. In files written since 1 January 2027. |

## Loading the files

Every recipe reads the same layout. Replace `my-bucket`, `PREFIX` and `GAME_ID`; leave out `PREFIX/` when you export to the bucket's root.

### BigQuery

BigQuery loads from Google Cloud Storage, so export to a Google Cloud Storage bucket (an HMAC key, endpoint `https://storage.googleapis.com`, region `auto`) or copy the files there. Save the schema as `events-schema.json`:

```json
[
	{ "name": "rid", "type": "INTEGER", "mode": "REQUIRED" },
	{ "name": "install", "type": "STRING", "mode": "REQUIRED" },
	{ "name": "session", "type": "STRING", "mode": "REQUIRED" },
	{ "name": "platform", "type": "STRING", "mode": "REQUIRED" },
	{ "name": "runtime", "type": "STRING", "mode": "REQUIRED" },
	{ "name": "version", "type": "STRING", "mode": "REQUIRED" },
	{ "name": "country", "type": "STRING", "mode": "NULLABLE" },
	{ "name": "type", "type": "STRING", "mode": "REQUIRED" },
	{ "name": "name", "type": "STRING", "mode": "NULLABLE" },
	{ "name": "status", "type": "STRING", "mode": "NULLABLE" },
	{ "name": "value", "type": "FLOAT", "mode": "NULLABLE" },
	{ "name": "item", "type": "STRING", "mode": "NULLABLE" },
	{ "name": "currency", "type": "STRING", "mode": "NULLABLE" },
	{ "name": "fields", "type": "JSON", "mode": "NULLABLE" },
	{ "name": "detail", "type": "STRING", "mode": "NULLABLE" },
	{ "name": "ts", "type": "INTEGER", "mode": "REQUIRED" },
	{ "name": "day", "type": "DATE", "mode": "REQUIRED" }
]
```

Load one day (BigQuery reads gzip-compressed NDJSON from Cloud Storage as it is):

```bash
bq load --source_format=NEWLINE_DELIMITED_JSON \
  my_dataset.events \
  'gs://my-bucket/PREFIX/GAME_ID/events/2026/12/07-*.ndjson.gz' \
  ./events-schema.json
```

Run it for each new day (for example from a daily script), or load a whole month with `…/events/2026/12/*.ndjson.gz`. Loading a day twice adds its rows twice: load each day once.

To query the files in place instead, make an external table over the bucket:

```bash
bq mkdef --source_format=NEWLINE_DELIMITED_JSON \
  'gs://my-bucket/PREFIX/GAME_ID/events/*' ./events-schema.json > events-def.json
```

The files are gzipped: set the definition's compression before making the table. In `events-def.json`, next to `"sourceFormat"`, add:

```json
"compression": "GZIP",
```

or with `jq`: `jq '.compression = "GZIP"' events-def.json > events-def.tmp && mv events-def.tmp events-def.json`. Then:

```bash
bq mk --external_table_definition=./events-def.json my_dataset.events_ext
```

An external table reads whatever is in the bucket, with no load step. Each query reads the files again, so load into a native table for heavy use.

### DuckDB

DuckDB reads the files straight from the bucket with the `httpfs` extension. Create a secret for the store (an S3 key; for R2 or Google Cloud Storage use their S3-compatible endpoint, written without `https://`):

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

For Amazon S3 itself, leave out `ENDPOINT` and `URL_STYLE` and give the bucket's region. Then:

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

SELECT day, currency, sum(value) AS revenue
FROM events WHERE type = 'business' GROUP BY ALL ORDER BY day;
```

DuckDB reads `.gz` files by their extension. Giving `read_ndjson` the columns, as above, keeps the types the same whether or not a day has errors or custom fields. `fields` is JSON: `fields->>'level'`.

### ClickHouse

ClickHouse reads the files with the `s3()` table function; the format is `JSONEachRow` and the compression is taken from the `.gz` extension. A path-style URL works with any S3-compatible store:

```sql
SELECT count()
FROM s3(
  'https://<account id>.r2.cloudflarestorage.com/my-bucket/PREFIX/GAME_ID/events/**/*.ndjson.gz',
  'your key id', 'your secret',
  'JSONEachRow',
  'rid UInt64, install String, session String, platform String, runtime String, version String,
   country Nullable(String), type String, name Nullable(String), status Nullable(String),
   value Nullable(Float64), item Nullable(String), currency Nullable(String), fields Nullable(String),
   detail Nullable(String), ts Int64, day Date'
)
SETTINGS input_format_json_read_objects_as_strings = 1;
```

Make a table from it (`fields` becomes a JSON string; the setting lets ClickHouse read the object as text):

```sql
CREATE TABLE events
ENGINE = MergeTree ORDER BY (type, day, rid)
AS SELECT *
FROM s3(
  'https://<account id>.r2.cloudflarestorage.com/my-bucket/PREFIX/GAME_ID/events/**/*.ndjson.gz',
  'your key id', 'your secret',
  'JSONEachRow',
  'rid UInt64, install String, session String, platform String, runtime String, version String,
   country Nullable(String), type String, name Nullable(String), status Nullable(String),
   value Nullable(Float64), item Nullable(String), currency Nullable(String), fields Nullable(String),
   detail Nullable(String), ts Int64, day Date'
)
SETTINGS input_format_json_read_objects_as_strings = 1;
```

To add a day later, run `INSERT INTO events SELECT * FROM s3('…/events/2026/12/08-*.ndjson.gz', …)` with the same columns and setting. For Amazon S3 the URL is `https://my-bucket.s3.<region>.amazonaws.com/PREFIX/GAME_ID/events/**/*.ndjson.gz`. Read a custom field with `JSONExtractString(fields, 'level')`.

### Metabase on DuckDB

Metabase has no DuckDB driver of its own; use the community DuckDB driver (`metabase_duckdb_driver`, from MotherDuck) by putting its `.jar` in Metabase's `plugins` folder and restarting.

1. Build a DuckDB file from the bucket with the DuckDB CLI, using the secret and the `events` view from the DuckDB recipe, as a table so Metabase doesn't read the bucket on every question:

   ```sql
   -- after the CREATE SECRET and CREATE VIEW events statements above
   ATTACH 'maywind.duckdb' AS warehouse;
   CREATE OR REPLACE TABLE warehouse.events AS SELECT * FROM events;
   ```

   Do the same for `installs` (columns `install`, `first_day`, `platform`, `runtime`, `version`, `country`, `source`) if you want them.

2. In Metabase, Admin > Databases > Add database > DuckDB, and give the path of `maywind.duckdb` (the Metabase server must be able to read the file).
3. Refresh the file on a schedule (a daily job that reruns step 1 after the export has finished, for example at 04:00 UTC). DuckDB lets one process write a file at a time, so refresh when no one is querying, or write a new file and swap it in.

Metabase then shows the `events` table to question builders: filter by `type` and `day`, and sum `value` by `currency` for revenue.
