-- Phase 7: what the admin's agent used each UTC day, per principal (a member's id, an API token's id, or admin_token)
-- and for the whole deployment (principal '*'): answers given, and the model's input and output tokens. Deployment-wide:
-- read by key before a chat, to hold it to the daily limits (the settings ai_daily_messages and
-- ai_daily_messages_per_member), and written once after each answer.
CREATE TABLE ai_usage (
  day TEXT NOT NULL,
  principal TEXT NOT NULL,
  messages INTEGER NOT NULL DEFAULT 0,
  input INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, principal)
) WITHOUT ROWID;
