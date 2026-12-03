-- The public key is also kept here so set_up_game can return it again on an idempotent retry.
ALTER TABLE projects ADD COLUMN public_key TEXT;
ALTER TABLE projects ADD COLUMN setup_key TEXT;
CREATE UNIQUE INDEX projects_setup_key ON projects (setup_key);
