-- Phase 3: saved analysis definitions, error groups, share links and dashboard templates.
CREATE TABLE segments (project_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, def TEXT NOT NULL,
  updated_at INTEGER NOT NULL, PRIMARY KEY (project_id, id));
CREATE TABLE funnels (project_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, def TEXT NOT NULL,
  updated_at INTEGER NOT NULL, PRIMARY KEY (project_id, id));
CREATE TABLE error_groups (project_id TEXT NOT NULL, fp TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
  resolved_at INTEGER, resolved_versions TEXT, note TEXT, PRIMARY KEY (project_id, fp));
-- One error group's events, newest first, without reading the game's whole history.
CREATE INDEX events_by_fp ON events (project_id, fp, ts) WHERE fp IS NOT NULL;
-- The events that carry fields, newest first: the field names a game sends are read on every game open, and most
-- events carry none.
CREATE INDEX events_with_fields ON events (project_id, ts) WHERE fields IS NOT NULL;
-- token_hash is UNIQUE across games, not led by project_id: a share link is looked up by its token before its game is
-- known (src/auth.ts), and the row it finds then pins the game.
CREATE TABLE shares (project_id TEXT NOT NULL, id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  dashboard TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER,
  revoked_at INTEGER, PRIMARY KEY (project_id, id));
-- Deployment-wide: a template is reusable in every game.
CREATE TABLE dashboard_templates (id TEXT PRIMARY KEY, name TEXT NOT NULL, layout TEXT NOT NULL,
  updated_at INTEGER NOT NULL);
