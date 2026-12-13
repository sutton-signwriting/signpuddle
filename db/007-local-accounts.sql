-- A non-HTTPS namespace cannot coincide with a configured OIDC issuer.
CREATE TABLE local_installation (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  issuer text UNIQUE NOT NULL DEFAULT ('urn:uuid:' || gen_random_uuid())
);
INSERT INTO local_installation DEFAULT VALUES;

CREATE TABLE local_accounts (
  principal_id uuid PRIMARY KEY REFERENCES principals,
  login text UNIQUE NOT NULL CHECK (login <> ''),
  password_hash text NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
  enabled boolean NOT NULL DEFAULT true,
  operator boolean NOT NULL DEFAULT false
);

CREATE TABLE local_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handle_digest bytea UNIQUE NOT NULL,
  principal_id uuid NOT NULL REFERENCES local_accounts,
  locale text NOT NULL,
  signed_in_at timestamptz NOT NULL,
  last_activity timestamptz NOT NULL,
  recent_auth_time timestamptz
);
CREATE INDEX ON local_sessions (principal_id);
CREATE INDEX ON local_sessions (last_activity);
CREATE INDEX ON local_sessions (signed_in_at);
