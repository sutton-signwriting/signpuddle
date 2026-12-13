-- A non-HTTPS namespace cannot coincide with a configured OIDC issuer.
CREATE TABLE local_installation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text GENERATED ALWAYS AS ('urn:uuid:' || id::text) STORED UNIQUE
);
CREATE UNIQUE INDEX local_installation_singleton ON local_installation ((true));
INSERT INTO local_installation DEFAULT VALUES;

CREATE TABLE local_accounts (
  principal_id uuid PRIMARY KEY REFERENCES principals,
  login text UNIQUE NOT NULL CHECK (login <> ''),
  password_hash text NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
  enabled boolean NOT NULL DEFAULT true,
  operator boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
);

CREATE TABLE local_account_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_name text NOT NULL DEFAULT session_user,
  principal_id uuid NOT NULL REFERENCES local_accounts,
  action text NOT NULL CHECK (action IN ('create', 'create-operator', 'reset', 'disable')),
  revision integer NOT NULL CHECK (revision > 0),
  result text NOT NULL DEFAULT 'applied',
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  UNIQUE (principal_id, revision)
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
