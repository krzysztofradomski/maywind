-- Phase 5: where notifications go (src/notify.ts). Deployment-wide, like settings: not erased with a game.
-- kind: email, slack, discord or webhook. target: the comma-separated addresses of an email channel, else the https
-- address posted to (Slack and Discord addresses are credentials: the API never lists them whole). secret: the key a
-- webhook's body is signed with (x-maywind-signature), shown once when the channel is made. last_ok: when a delivery
-- last worked. last_error and last_fix: the last delivery's failure and what to do about it, NULL after a success.
CREATE TABLE channels (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL,
  secret TEXT NOT NULL, created_at INTEGER NOT NULL, last_ok INTEGER, last_error TEXT, last_fix TEXT);
