-- The key a game had before its present one (public_key). Both work while players update; NULL once it is turned off.
ALTER TABLE projects ADD COLUMN previous_key TEXT;
