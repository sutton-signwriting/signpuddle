-- Private review and interrupted form values expire with the submitting session.
CREATE TABLE collection_settings_forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_session uuid REFERENCES partner_sessions ON DELETE CASCADE,
  local_session uuid REFERENCES local_sessions ON DELETE CASCADE,
  CHECK (num_nonnulls(partner_session, local_session) = 1),
  collection_id uuid NOT NULL REFERENCES collections ON DELETE CASCADE,
  interrupted boolean NOT NULL DEFAULT false,
  fields jsonb NOT NULL
);
CREATE INDEX ON collection_settings_forms (partner_session);
CREATE INDEX ON collection_settings_forms (local_session);
