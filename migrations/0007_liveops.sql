-- Phase 4: config rules, experiment audiences and traffic, experiment plans, and daily segment membership.
ALTER TABLE configs ADD COLUMN rules TEXT;          -- JSON ConfigRule[] published with the version; NULL before rules existed
ALTER TABLE experiments ADD COLUMN audience TEXT;   -- JSON Audience or NULL
ALTER TABLE experiments ADD COLUMN traffic INTEGER NOT NULL DEFAULT 100;
ALTER TABLE experiments ADD COLUMN plan TEXT;       -- JSON { primary, mde, auto } (Task 4)
-- Which saved segments an install is in, refreshed daily. Read by install on GET /v1/c, so the install leads the key.
CREATE TABLE segment_members (project_id TEXT NOT NULL, segment TEXT NOT NULL, install_id TEXT NOT NULL,
  PRIMARY KEY (project_id, install_id, segment)) WITHOUT ROWID;
