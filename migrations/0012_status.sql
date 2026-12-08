-- Phase 5: the status page. One check per component per 5-minute slot (ts is the slot's start, in ms); ok is 1 or 0;
-- ms is how long the check took. Deployment-wide, kept 90 days (the status job drops older rows).
CREATE TABLE status_checks (ts INTEGER NOT NULL, component TEXT NOT NULL, ok INTEGER NOT NULL, ms INTEGER,
  PRIMARY KEY (component, ts)) WITHOUT ROWID;
-- Incident notes shown on the public page, open (resolved_at NULL) until someone resolves them.
CREATE TABLE status_notes (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL, resolved_at INTEGER);
