-- Phase 5: the job runner (src/jobs.ts) and deployment-wide settings.
-- One row per job. last_run: when it last finished a period's work, which decides when it is next due. last_ok: when
-- it last succeeded. last_error: the last run's error, NULL after a success. running_since: the lease of a run in
-- progress, NULL when none. A lease older than 10 minutes is a run that died, and the next tick takes it over.
CREATE TABLE job_runs (name TEXT PRIMARY KEY, last_run INTEGER, last_ok INTEGER, last_error TEXT,
  duration_ms INTEGER, running_since INTEGER);
-- Deployment-wide settings, one value per key. A job that visits one game per run keeps its place here (cursor:<job>).
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
