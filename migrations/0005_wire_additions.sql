ALTER TABLE events ADD COLUMN fields TEXT;
ALTER TABLE events ADD COLUMN detail TEXT;
ALTER TABLE events ADD COLUMN fp TEXT;
ALTER TABLE events ADD COLUMN n INTEGER;
CREATE UNIQUE INDEX events_once ON events (project_id, install_id, session_id, n) WHERE n IS NOT NULL;
CREATE TABLE ingest_health (project_id TEXT NOT NULL, day TEXT NOT NULL, reason TEXT NOT NULL,
  n INTEGER NOT NULL, sample TEXT, PRIMARY KEY (project_id, day, reason)) WITHOUT ROWID;
CREATE INDEX events_by_type_ts ON events (project_id, type, ts);
