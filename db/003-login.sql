CREATE TABLE auth_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state_digest bytea NOT NULL UNIQUE,
  browser_digest bytea NOT NULL,
  issuer text NOT NULL,
  client_id text NOT NULL,
  redirect_uri text NOT NULL,
  intent text NOT NULL CHECK (intent = 'sign-in'),
  nonce text NOT NULL,
  verifier text NOT NULL,
  return_path text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '10 minutes'
);
CREATE INDEX auth_transactions_expiry ON auth_transactions (expires_at);

CREATE TABLE partner_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handle_digest bytea NOT NULL UNIQUE,
  principal_id uuid NOT NULL REFERENCES principals,
  client_id text NOT NULL,
  sid text NOT NULL,
  signed_in_at timestamptz NOT NULL,
  last_activity timestamptz NOT NULL,
  access_token text NOT NULL,
  access_expires_at timestamptz NOT NULL
);
CREATE INDEX partner_sessions_expiry ON partner_sessions (access_expires_at);
