ALTER TABLE media_installation ADD COLUMN exports_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_id uuid NOT NULL REFERENCES collections ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision>0),
  status text NOT NULL DEFAULT 'queued',
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0,
  lease uuid,
  lease_until timestamptz,
  generation uuid,
  manifest jsonb,
  progress integer NOT NULL DEFAULT 0,
  failure text CHECK (failure IN ('build','switch','lease')),
  actor_id uuid REFERENCES principals,
  format text CHECK (format IN ('csv', 'json')),
  policy_revision integer CHECK (policy_revision>0),
  expires_at timestamptz,
  private_file uuid,
  CHECK ((actor_id IS NULL AND format IS NULL AND policy_revision IS NULL AND expires_at IS NULL)
    OR (actor_id IS NOT NULL AND format IS NOT NULL AND policy_revision IS NOT NULL AND expires_at IS NOT NULL)),
  UNIQUE NULLS NOT DISTINCT (collection_id, actor_id, format)
);

-- All writers, including the offline importer, advance the same revision.
-- Replacing the lease fences an in-flight build without waiting for its I/O.
CREATE FUNCTION queue_exports() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.published AND NEW.public_level=1 AND NEW.archived_at IS NULL THEN
    INSERT INTO exports(collection_id,revision) VALUES (NEW.id,NEW.content_revision)
    ON CONFLICT (collection_id, actor_id, format) DO UPDATE SET revision=excluded.revision,
      status='queued', attempts=0, progress=0, failure=NULL, available_at=clock_timestamp(), lease=NULL, lease_until=NULL;
  ELSE
    DELETE FROM exports WHERE collection_id=NEW.id AND actor_id IS NULL;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER export_changes AFTER INSERT OR UPDATE OF content_revision, published,
  public_level, archived_at, kind, language ON collections FOR EACH ROW EXECUTE FUNCTION queue_exports();

INSERT INTO exports(collection_id,revision)
  SELECT id,content_revision FROM collections WHERE published AND public_level=1 AND archived_at IS NULL;

CREATE VIEW public_exports AS
  SELECT c.id, x.manifest->'files' ? 'dictionary.json' AS dictionary,
    x.manifest->'files' ? 'alphabet.json' AS alphabet, x.manifest->>'revision' AS revision
  FROM public_collections c LEFT JOIN exports x ON x.collection_id=c.id AND x.actor_id IS NULL;
