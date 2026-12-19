-- One active window per reader, including while the callback exchanges its code.
CREATE UNLOGGED TABLE login_windows (
  reader_digest bytea PRIMARY KEY,
  state_digest bytea NOT NULL UNIQUE,
  channel uuid NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX login_windows_expiry ON login_windows (expires_at);
