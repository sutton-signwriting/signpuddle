-- A pending proposal belongs to one browser session. It disappears on logout.
CREATE TABLE grant_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_session uuid REFERENCES partner_sessions ON DELETE CASCADE,
  local_session uuid REFERENCES local_sessions ON DELETE CASCADE,
  CHECK (num_nonnulls(partner_session, local_session) = 1),
  collection_id uuid NOT NULL REFERENCES collections ON DELETE CASCADE,
  policy_revision integer NOT NULL CHECK (policy_revision > 0),
  target uuid NOT NULL REFERENCES principals ON DELETE CASCADE,
  level smallint NOT NULL CHECK (level BETWEEN 0 AND 5),
  page integer NOT NULL CHECK (page > 0)
);
CREATE INDEX ON grant_reviews (partner_session);
CREATE INDEX ON grant_reviews (local_session);

-- The preview and the live permission use the same defaults.
CREATE FUNCTION effective_access(public_level smallint, registered_level smallint, explicit_level smallint)
RETURNS smallint LANGUAGE sql IMMUTABLE AS $$
  SELECT greatest(public_level, registered_level, explicit_level)
$$;

CREATE OR REPLACE FUNCTION collection_access(actor uuid)
RETURNS TABLE (id uuid, level smallint) LANGUAGE sql STABLE AS $$
  SELECT c.id, effective_access(c.public_level, CASE WHEN actor IS NOT NULL THEN c.registered_level END, g.level)
  FROM collections c LEFT JOIN collection_grants g ON g.collection_id=c.id AND g.principal_id=actor
  WHERE c.published AND c.archived_at IS NULL
$$;
