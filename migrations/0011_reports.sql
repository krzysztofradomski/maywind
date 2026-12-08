-- Phase 5: scheduled reports (src/reports.ts, sent by the job in src/jobs/reports.ts). project_id is a game's id, or
-- NULL for a portfolio report over every game its maker can see. A game's reports are erased with it; a portfolio
-- report is deployment-wide. At most 20 in all (checked in the INSERT).
-- schedule: { every: day|week|month, hour (UTC), weekday (0 = Sunday) or monthday (1 to 28) } as JSON. content: which
-- sections it holds, and an optional dashboard to open and saved segment to narrow to, as JSON. channels: a JSON
-- array of up to 3 channel ids; a deleted channel is skipped. created_by: who it sends as, "admin_token" or
-- "user:<id>" (editing a report makes it the editor's). origin: the admin's address when it was saved, which its links
-- start with. last_sent: when it last went out, or was last refused, for a slot; last_error: why it was not sent then,
-- or NULL when it went out.
CREATE TABLE reports (id TEXT PRIMARY KEY, project_id TEXT, name TEXT NOT NULL, schedule TEXT NOT NULL,
  content TEXT NOT NULL, channels TEXT NOT NULL, last_sent INTEGER, created_by TEXT NOT NULL,
  origin TEXT NOT NULL, created_at INTEGER NOT NULL, last_error TEXT);
CREATE INDEX reports_by_project ON reports (project_id);
