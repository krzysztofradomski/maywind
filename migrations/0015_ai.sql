-- Phase 7: what the admin's agent used each UTC day, per principal (a member's id, which the API tokens they made
-- share; an API token's id when no member made it; or admin_token) and for the whole deployment (principal '*'):
-- answered questions, and the model's input and output tokens. Deployment-wide. Before the model runs, a chat reserves
-- one message on its principal's row and on '*', each only while under its daily limit (the settings
-- ai_daily_messages and ai_daily_messages_per_member), in one batch. An answered chat adds its tokens after; a chat
-- that gets no answer gives its message back, keeping the tokens it spent, and a row left with nothing is deleted.
CREATE TABLE ai_usage (
  day TEXT NOT NULL,
  principal TEXT NOT NULL,
  messages INTEGER NOT NULL DEFAULT 0,
  input INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, principal)
) WITHOUT ROWID;
