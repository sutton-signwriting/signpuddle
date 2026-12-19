CREATE UNLOGGED TABLE visit_bookmarks (
  handle_digest bytea PRIMARY KEY,
  form_key bytea NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  entries uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(entries) <= 100)
);
CREATE INDEX visit_expiry ON visit_bookmarks (expires_at);

-- An initial sign-in may be canceled. Resume only in the initiating browser session.
ALTER TABLE auth_transactions ADD COLUMN initiator_digest bytea;
