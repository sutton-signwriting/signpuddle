-- The queued revision can advance independently of the published files.
-- Keep build diagnostics and storage identifiers out of the public view.
CREATE OR REPLACE VIEW public_exports AS
  SELECT c.id, x.manifest->'files' ? 'dictionary.json' AS dictionary,
    x.manifest->'files' ? 'alphabet.json' AS alphabet, x.manifest->>'revision' AS revision,
    x.manifest->>'timestamp' AS built_at, x.manifest->'files' AS files,
    x.status='succeeded' AND x.manifest->>'revision'=x.revision::text AS current_version
  FROM public_collections c LEFT JOIN exports x ON x.collection_id=c.id
    AND x.actor_id IS NULL AND x.generation IS NOT NULL;
