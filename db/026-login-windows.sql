-- One active sign-in per reader, including while the callback exchanges its code.
-- Ordinary links have no channel but must compete with the reader's windows.
ALTER TABLE auth_transactions ADD COLUMN reader_bound boolean NOT NULL DEFAULT false;
CREATE UNLOGGED TABLE login_windows (
  reader_digest bytea PRIMARY KEY,
  state_digest bytea NOT NULL UNIQUE,
  channel uuid,
  expires_at timestamptz NOT NULL
);
CREATE INDEX login_windows_expiry ON login_windows (expires_at);
