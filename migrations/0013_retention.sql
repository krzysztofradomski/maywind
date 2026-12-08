-- Phase 6: how long a game keeps its events, in days (7 to 3650); NULL keeps them until the game is deleted. The daily
-- housekeeping (src/jobs/prune.ts) deletes the events of days before the cut-off; installs stay.
ALTER TABLE projects ADD COLUMN retention_days INTEGER;
