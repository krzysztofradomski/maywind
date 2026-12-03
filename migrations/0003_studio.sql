-- Purchases, economy and ad events; coarse country; first-seen table; remote config, experiments, custom dashboards.
ALTER TABLE events ADD COLUMN country TEXT;   -- two-letter code from Cloudflare's edge. The IP itself is never read or stored.
ALTER TABLE events ADD COLUMN item TEXT;      -- business: where it was bought; resource: what it was spent on / earned from; ad: network
ALTER TABLE events ADD COLUMN currency TEXT;  -- business: ISO 4217 code
CREATE INDEX events_by_ts ON events (project_id, ts);

-- One row per install: makes new installs, retention and LTV cheap.
CREATE TABLE install_log (
  project_id TEXT NOT NULL,
  install_id TEXT NOT NULL,
  first_day TEXT NOT NULL,
  platform TEXT NOT NULL,
  runtime TEXT NOT NULL,
  version TEXT NOT NULL,   -- version the install was first seen on
  country TEXT,
  PRIMARY KEY (project_id, install_id)
) WITHOUT ROWID;
CREATE INDEX installs_by_day ON install_log (project_id, first_day);
INSERT INTO install_log
  SELECT project_id, install_id, MIN(day), MIN(platform), MIN(runtime), MIN(version), NULL FROM events GROUP BY project_id, install_id;

-- Which A/B variant an install got. Assignment happens in the SDK; the first report wins.
CREATE TABLE assignments (
  project_id TEXT NOT NULL,
  experiment TEXT NOT NULL,
  install_id TEXT NOT NULL,
  variant TEXT NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (project_id, experiment, install_id)
) WITHOUT ROWID;

CREATE TABLE experiments (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,     -- draft | running | stopped
  variants TEXT NOT NULL,   -- JSON: [{ "name": "control", "weight": 1, "values": { ... } }]
  goal TEXT,                -- optional custom event name counted as a conversion
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  stopped_at INTEGER,
  PRIMARY KEY (project_id, id)
);

-- Every published remote config is kept, so any version can be restored.
CREATE TABLE configs (
  project_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  json TEXT NOT NULL,
  note TEXT,
  published_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, version)
);

CREATE TABLE dashboards (
  project_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  layout TEXT NOT NULL,     -- JSON: [{ "metric": "dau", "viz": "line", "w": 6, ... }]
  position INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, id)
);
CREATE INDEX events_by_install ON events (project_id, install_id, day);
