-- Only the verified account key survives rendering. No search text or profile.
CREATE TABLE partner_choices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_session uuid NOT NULL REFERENCES partner_sessions ON DELETE CASCADE,
  collection_id uuid NOT NULL REFERENCES collections ON DELETE CASCADE,
  issuer text NOT NULL,
  subject text NOT NULL,
  authorization_revision integer NOT NULL,
  policy_revision integer NOT NULL,
  country text NOT NULL,
  region text,
  require_site_grant boolean NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX ON partner_choices (partner_session);
CREATE INDEX ON partner_choices (expires_at);
