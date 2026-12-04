-- Phase 3: saved analysis definitions, error groups, share links and dashboard templates.
CREATE TABLE segments (project_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, def TEXT NOT NULL,
  updated_at INTEGER NOT NULL, PRIMARY KEY (project_id, id));
CREATE TABLE funnels (project_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, def TEXT NOT NULL,
  updated_at INTEGER NOT NULL, PRIMARY KEY (project_id, id));
CREATE TABLE error_groups (project_id TEXT NOT NULL, fp TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
  resolved_at INTEGER, resolved_versions TEXT, note TEXT, PRIMARY KEY (project_id, fp));
-- One error group's events, newest first, without reading the game's whole history.
CREATE INDEX events_by_fp ON events (project_id, fp, ts) WHERE fp IS NOT NULL;
CREATE TABLE shares (project_id TEXT NOT NULL, id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  dashboard TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER,
  revoked_at INTEGER, PRIMARY KEY (project_id, id));
-- Deployment-wide: a template is reusable in every game.
CREATE TABLE dashboard_templates (id TEXT PRIMARY KEY, name TEXT NOT NULL, layout TEXT NOT NULL,
  updated_at INTEGER NOT NULL);
