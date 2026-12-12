CREATE TABLE partner_ended_sessions (
  issuer text NOT NULL,
  client_id text NOT NULL,
  subject text NOT NULL,
  sid text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (issuer, client_id, subject, sid)
);
CREATE INDEX partner_ended_expiry ON partner_ended_sessions (expires_at);
CREATE INDEX partner_sessions_principal ON partner_sessions (principal_id, client_id);
