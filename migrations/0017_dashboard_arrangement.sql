-- The order a game's dashboards take in the sidebar, and which are left out of it, built-in ones included. JSON:
-- { "order": ["quality", "d1abc", ...], "hidden": ["economy"] }. NULL is the usual order with none hidden.
ALTER TABLE projects ADD COLUMN dashboards_arranged TEXT;
