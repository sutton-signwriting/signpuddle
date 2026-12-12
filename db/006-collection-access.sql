CREATE TABLE collection_grants (
  collection_id uuid REFERENCES collections,
  principal_id uuid REFERENCES principals,
  level smallint NOT NULL CHECK (level BETWEEN 1 AND 5),
  grantor_id uuid NOT NULL REFERENCES principals,
  origin text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (collection_id, principal_id)
);
CREATE INDEX ON collection_grants (principal_id);

CREATE FUNCTION collection_access(actor uuid)
RETURNS TABLE (id uuid, level smallint) LANGUAGE sql STABLE AS $$
  SELECT c.id, greatest(c.public_level, CASE WHEN actor IS NOT NULL THEN c.registered_level END, g.level)
  FROM collections c LEFT JOIN collection_grants g ON g.collection_id=c.id AND g.principal_id=actor
  WHERE c.published AND c.archived_at IS NULL
$$;

CREATE VIEW active_entries AS
  SELECT e.id, collection_id, sign, signtext, e.text, source, detail, attribution,
    created_at, updated_at, ARRAY(SELECT term FROM terms WHERE entry_id=e.id ORDER BY ordinal) AS terms
  FROM entries e WHERE deleted_at IS NULL;

CREATE OR REPLACE VIEW public_entries AS
  SELECT e.* FROM active_entries e JOIN public_collections c ON c.id=e.collection_id;

ALTER TABLE partner_session_status ADD COLUMN grant_cache jsonb;
CREATE FUNCTION discard_closed_grants() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.closing_at IS NOT NULL THEN NEW.grant_cache := NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER clear_grant_cache BEFORE UPDATE ON partner_session_status
  FOR EACH ROW EXECUTE FUNCTION discard_closed_grants();

CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES principals,
  collection_id uuid NOT NULL REFERENCES collections,
  action text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  old_policy jsonb,
  new_policy jsonb NOT NULL,
  result text NOT NULL DEFAULT 'applied',
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid()
);
CREATE INDEX ON audit_events (collection_id, revision);
