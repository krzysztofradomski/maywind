ALTER TABLE events ADD COLUMN fields TEXT;
ALTER TABLE events ADD COLUMN detail TEXT;
ALTER TABLE events ADD COLUMN fp TEXT;
ALTER TABLE events ADD COLUMN n INTEGER;
CREATE UNIQUE INDEX events_once ON events (project_id, install_id, session_id, n) WHERE n IS NOT NULL;
