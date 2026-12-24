-- No query finds events by session: events_once keeps a resent event out, and per-session numbers are read by day or by
-- type. The index still cost a row written for every event, one of nine.
DROP INDEX events_by_session;
