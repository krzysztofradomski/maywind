CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- No IP addresses or user agents, by design.
CREATE TABLE events (
  project_id TEXT NOT NULL,
  install_id TEXT NOT NULL,  -- random per install, not tied to a device or person
  session_id TEXT NOT NULL,
  platform TEXT NOT NULL,    -- the OS: ios | android | windows | macos | linux | tvos | visionos | other
  runtime TEXT NOT NULL,     -- browser | app
  version TEXT NOT NULL,     -- game version
  type TEXT NOT NULL,        -- session_start | session_end | progress | design | error
  name TEXT,                 -- stage, custom event name or error message
  status TEXT,               -- progress: start | complete | fail
  value REAL,
  ts INTEGER NOT NULL,       -- client time, ms since epoch
  day TEXT NOT NULL          -- UTC date of ts, YYYY-MM-DD
);

-- project_id leads every index.
CREATE INDEX events_by_day ON events (project_id, day, install_id);
CREATE INDEX events_by_name ON events (project_id, type, name);
CREATE INDEX events_by_session ON events (project_id, session_id, ts);
-- A game's events in the order they were written (an index holds the rowid after its columns): raw events are paged
-- by rowid from a cursor, so each page seeks to it instead of reading its range again.
CREATE INDEX events_in_order ON events (project_id);
