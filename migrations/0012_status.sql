-- Phase 5: the status page. One row per day (UTC, YYYY-MM-DD) and component, which each 5-minute heartbeat updates:
-- up counts the day's slots whose check passed, first_ts and last_ts are the day's first and latest slots checked (ms),
-- last_ok whether that latest check passed. The page reads at most 6 components by 90 days of these, by the key's
-- range on day; the daily housekeeping drops days past 91, by the same range. Deployment-wide.
CREATE TABLE status_days (day TEXT NOT NULL, component TEXT NOT NULL, up INTEGER NOT NULL, first_ts INTEGER NOT NULL,
  last_ts INTEGER NOT NULL, last_ok INTEGER NOT NULL, PRIMARY KEY (day, component)) WITHOUT ROWID;
-- Incident notes shown on the public page, open (resolved_at NULL) until someone resolves them.
CREATE TABLE status_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL, resolved_at INTEGER);
