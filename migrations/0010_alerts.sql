-- Phase 5: alerts (src/alerts.ts, checked by the jobs in src/jobs/alerts.ts). Per game, erased with it.
-- rule: the checked rule as JSON (kind and what that kind needs). channels: a JSON array of up to 3 channel ids; a
-- deleted channel is skipped. state: ok or firing, since: when it started firing. last_notified: the last notification
-- (the first, a reminder or the all-clear). told: what the channels last heard, firing or ok; it differs from state
-- while a mute hides a change. muted_until: no notification before this time; the alert is still checked.
-- cadence: fast (every 5 minutes) or daily (from 01:00 UTC), from the rule. last_checked: when the job last looked,
-- which decides when it is due. last_value and last_sentence: what it saw then. memo: what a check keeps for the next
-- (the refused batches counted at each check of the last hour). origin: the admin's address when the alert was saved,
-- which the links in its notifications start with.
CREATE TABLE alerts (project_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, rule TEXT NOT NULL,
  channels TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'ok', since INTEGER, last_notified INTEGER,
  told TEXT NOT NULL DEFAULT 'ok',
  muted_until INTEGER, created_by TEXT NOT NULL, cadence TEXT NOT NULL, last_checked INTEGER, last_value REAL,
  last_sentence TEXT, memo TEXT, origin TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (project_id, id));
-- The alert jobs' read of the alerts due, across games (src/jobs/alerts.ts): in the order they are checked, so the read
-- stops at its limit. The one index on a game's table that doesn't lead with project_id; it names no game's data.
CREATE INDEX alerts_due ON alerts (cadence, COALESCE(last_checked, created_at), id);
