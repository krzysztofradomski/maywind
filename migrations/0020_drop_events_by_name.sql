-- No query reads events by name: those that pick a name also pick a time or a day, and are found by that. Every metric,
-- segment rule and funnel reads the same rows without it, and it cost a row written for every event, one of eight.
DROP INDEX events_by_name;
