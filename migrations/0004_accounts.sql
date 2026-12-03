CREATE TABLE users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL, games TEXT NOT NULL DEFAULT '*',      -- '*' or a JSON array of game ids
  pw_hash TEXT, pw_salt TEXT, pw_iter INTEGER,              -- pw_iter: PBKDF2 rounds; null means 100000
  gen INTEGER NOT NULL DEFAULT 0, -- gen: bumped to end every session
  created_at INTEGER NOT NULL, disabled_at INTEGER
);
CREATE TABLE invites (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, purpose TEXT NOT NULL, -- invite | reset
  expires_at INTEGER NOT NULL, used_at INTEGER, issued_by TEXT);
CREATE TABLE api_tokens (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, user_id TEXT,
  role TEXT NOT NULL, games TEXT NOT NULL, write INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, last_used_day TEXT, expires_at INTEGER, revoked_at INTEGER);
CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, actor TEXT NOT NULL,
  actor_kind TEXT NOT NULL, game TEXT, action TEXT NOT NULL, target TEXT, detail TEXT);
CREATE INDEX audit_by_game ON audit (game, ts);
CREATE INDEX audit_by_ts ON audit (ts);
