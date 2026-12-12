ALTER TABLE partner_sessions
  ADD COLUMN remembered boolean NOT NULL DEFAULT false;

ALTER TABLE partner_sessions
  ADD COLUMN refresh_ciphertext bytea,
  ADD COLUMN recent_auth_time timestamptz,
  ADD COLUMN first_activity timestamptz;

ALTER TABLE partner_sessions ADD COLUMN additional_sids text[] NOT NULL DEFAULT '{}';
ALTER TABLE auth_transactions
  DROP CONSTRAINT auth_transactions_intent_check,
  ADD COLUMN session_id uuid REFERENCES partner_sessions ON DELETE CASCADE,
  ADD CHECK ((intent = 'sign-in' AND session_id IS NULL)
          OR (intent IN ('continue', 'step-up') AND session_id IS NOT NULL));
CREATE INDEX auth_transactions_session ON auth_transactions (session_id);

-- Logout must be able to disable access while renewal holds the session lock.
CREATE TABLE partner_session_status (
  session_id uuid PRIMARY KEY REFERENCES partner_sessions ON DELETE CASCADE,
  closing_at timestamptz
);
INSERT INTO partner_session_status (session_id) SELECT id FROM partner_sessions;
CREATE INDEX pending_revocations ON partner_session_status (closing_at) WHERE closing_at IS NOT NULL;
