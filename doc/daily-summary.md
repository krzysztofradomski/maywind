# The daily summary table: a design

Status: a design, not built. The figures were measured on 1 January 2027 with a prototype on a local D1, on the demo game: 30
days shown, 184 players a day, 19 events and 1.6 sessions for each of them.

## The problem

Nearly every chart asks who played, when and for how long, and works it out from every event of the period. One check-in
(the Overview and two dashboards) reads about 36,400 rows for each daily player. Workers Free allows 5 million rows read a
day, so one check-in a day stops fitting at about **137 daily players**. Writes would last to about 570.

## The plan, in three steps

Each step works alone and gives the same answers as today. They are in the order of what they save for the work.

| After step                                    | Overview, rows read | An average dashboard | Per daily player | Daily players on Free |
| --------------------------------------------- | ------------------- | -------------------- | ---------------- | --------------------- |
| Today                                         | 3,448,000           | 1,626,000            | 36,400           | 137                   |
| 1. Ask for one event type by time             | 2,621,000           | 942,000              | 24,500           | 204                   |
| 2. Read sessions from a summary table         | 886,000             | 415,000              | 9,300            | 536                   |
| 3. Count weekly and monthly players in a pass | 429,000             | 330,000              | 5,900            | 845                   |

Writing the table costs about 10 more rows for each daily player (175 become 185), so after step 3 writes are the limit, at
about **540 daily players**: four times today's. Steps 1 and 3 without the table would reach 237.

### Step 1: ask for one event type by time

No table and no migration. `events_by_type_ts` holds (game, type, ts), but the queries for one type name the `day`, so SQLite
takes `events_by_day` and reads every event of the period. The 137 purchases of a month cost 100,834 rows. Written as
below they cost 275:

```sql
WHERE type = 'business' AND +day BETWEEN :from AND :to AND ts BETWEEN :from_ms AND :to_ms
```

The `+` stops SQLite from using the day's index, and both conditions mean the same, as `day` is the UTC date of `ts`. Adding
`ts` without the `+` changes nothing: SQLite still takes the other index. It serves purchases, errors, stages, measurements,
ads and currencies.

### Step 2: the table

One row for each session and day, kept up to date as events arrive:

```sql
CREATE TABLE session_days (
  project_id TEXT NOT NULL,
  day        TEXT NOT NULL,
  install_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  platform   TEXT NOT NULL,
  runtime    TEXT NOT NULL,
  version    TEXT NOT NULL,
  country    TEXT NOT NULL DEFAULT '',  -- '' for unknown: a primary key holds no NULL here
  first_ts   INTEGER NOT NULL,
  last_ts    INTEGER NOT NULL,
  events     INTEGER NOT NULL,
  errors     INTEGER NOT NULL,          -- every severity
  bad        INTEGER NOT NULL,          -- 1 when one was an error or critical: the session isn't error-free
  PRIMARY KEY (project_id, day, install_id, session_id, platform, runtime, version, country)
) WITHOUT ROWID;
```

- **Why a session, not a player's day.** Session length, sessions for each player, error-free sessions and both spreads need the
  session. It costs 1.6 rows where a player's day would be one, and it is still 12 times fewer rows than the events.
- **Why every filter is in the key.** A country or version can change during a session. Then the session has two rows, and each
  filter still counts exactly what it counts today.
- **Why no more indexes.** Every read is for a game and a range of days, which the key leads with. Without a rowid, a row is
  written once.
- **Size.** 173 bytes a row, about 275 for each player and day, where the events take about 5,100: 5% more.

**What reads it:** daily, weekly and monthly players, stickiness, sessions, session length, play time, returning players, every
retention chart that isn't about one event, error-free sessions, events in total, the Audience tables, and most of the Overview.

**What stays on the events:** charts by the hour, event names and fields, funnels, the feature matrix, performance, money and
errors by message. Step 1 covers most of those.

#### Writing it

`append` gets one more statement, before the one that stores the events and in the same transaction. It counts the batch's
events that aren't stored yet, so a batch sent twice counts once:

```sql
INSERT INTO session_days
SELECT ?1, <day, install, session, platform, runtime, version, country>,
       MIN(ts), MAX(ts), COUNT(*), <errors>, <bad>
FROM json_each(?2) AS batch
WHERE n IS NULL OR NOT EXISTS (SELECT 1 FROM events WHERE <the same game, install, session and n>)
GROUP BY <the key>
ON CONFLICT DO UPDATE SET first_ts = MIN(first_ts, excluded.first_ts), last_ts = MAX(last_ts, excluded.last_ts),
  events = events + excluded.events, errors = errors + excluded.errors, bad = MAX(bad, excluded.bad);
```

Measured: one row written for each batch (two over midnight), none for a repeated one, and two rows read for each event. After 250
random batches, with retries, sessions over midnight and events out of order, each row equalled a recount of the events.

#### Filling in the past

A migration can't do it: on a large database one statement would run past D1's time limit. So a game remembers from which day its
summary is complete, in a new column `projects.summary_from`. The migration sets it to two days ahead for the games that
exist, so that the new Worker is surely running by then, and to `''` (always) for new ones.

`projectQuery` gets a view, `sess`, that joins both sides, so no metric has to know how far the filling has come:

```sql
sess AS (SELECT ... FROM session_days WHERE project_id = ?1 AND day >= summary_from
         UNION ALL
         SELECT ..., MIN(ts), MAX(ts), COUNT(*), ... FROM events WHERE project_id = ?1 AND day < summary_from GROUP BY ...)
```

A job then walks back one day at a time. In one transaction it recounts a finished day from its events, replacing what was there, and
moves `summary_from` to that day. Charts get cheaper as it goes. With half the days filled, every answer was still the same.

It reads two rows for each event and writes one for each session, so it stops for the day after 250,000 events: about 500,000
rows read and 21,000 written, a tenth and a fifth of what Free allows. A full free database (500 MB, about 1.85 million events)
takes about 8 days.

#### The rest of the code it touches

- `PROJECT_TABLES` and `INSTALL_TABLES` in `src/db.ts`, so that deleting a game or erasing an install takes its rows along.
- The demo seed needs nothing: it writes through `append`.
- Docs: rows written for each event batch (`limits.md`, `pricing.md`), retention and erasure, privacy.

### Step 3: weekly and monthly players in one pass

Today each of the 30 days counts the players of its own last 30 days, which reads the same rows 30 times. Instead, a player who
was active on day `a`, and next on day `b`, counts from `a` until `b` or `a + 30`, whichever comes first. So each active day
adds one and takes one away, and a running sum gives every day's count in one pass.

It also fixes a bug: today a day on which nobody played shows 0 weekly and monthly players, instead of those of the days
before it. The answer has to be carried over such days.

## To decide: what happens when events are deleted

A game can delete its events after a number of days. The summary could outlive them, and keep years of history for 5% of the
space. But its rows hold the random install id, and the retention page says today which data goes.

1. **Delete the rows with the events.** Nothing that was promised changes, and no history is gained.
2. **Keep them, as a choice for each game, off for the games that exist.** Players, sessions and retention stay readable for ever,
   with every filter. Erasing an install still takes its rows.
3. **Keep only totals for each day, without ids.** No ids stay, but weekly and monthly players, retention and new filters are
   lost, as they can't be worked out from totals.

The recommendation is 1 when the table is built and 2 after it, as a setting of its own.

## What was considered and left out

- **A job that builds the table every night.** Today's figures would need a second way to read, and players who were offline
  send events days later, so most past days would have to be counted again each night.
- **A trigger on `events`.** As exact, but it writes a row for each event (19 for each daily player) instead of each batch (10).
- **Totals for each day only.** Players can't be added up over days: one person plays on many of them.
- **Wider indexes on `events`.** Tried before. They didn't help, and each one adds a row to every event written.

## Tests it needs

- Every metric on the Overview and the default dashboards answers the same from the table, from the events, and with the
  table half filled, on the demo game and with each filter.
- After random batches, retries included, the table equals a recount of the events.
- The filling job stays within its budget, goes on where it stopped, and counts late events that arrive while it runs.
- Erasing an install and deleting a game leave no row behind. `test/unit/plans.test.ts` covers the job's reads.
- The rows read for one check-in are kept as a limit, so that a later change can't quietly undo this.

## Order of work

1. Step 1, released alone: no migration, and it helps every game at once.
2. Step 3, also alone, with the fix for quiet days.
3. Step 2: the migration, `append` and the job first, then the metrics, moved over one group at a time behind the tests above.

The prototype left two things open: how long the filling takes on a large hosted database, and the filters by source and
segment, which it did not measure.
