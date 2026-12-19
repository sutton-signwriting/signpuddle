-- Only the last interrupted creation form is held for a browser session.
CREATE TABLE collection_creation_forms (
  partner_session uuid UNIQUE REFERENCES partner_sessions ON DELETE CASCADE,
  local_session uuid UNIQUE REFERENCES local_sessions ON DELETE CASCADE,
  CHECK (num_nonnulls(partner_session, local_session) = 1),
  fields jsonb NOT NULL
);
