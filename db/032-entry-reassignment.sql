-- Ownership can change and change back without a new publication.
ALTER TABLE entries ADD COLUMN owner_revision integer NOT NULL DEFAULT 0;
ALTER TABLE draft_recoveries ADD COLUMN owner_revision integer NOT NULL DEFAULT 0;

CREATE FUNCTION advance_owner_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.owner_revision := OLD.owner_revision + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER advance_owner_revision BEFORE UPDATE OF owner_id ON entries
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id)
  EXECUTE FUNCTION advance_owner_revision();

-- Let the web role change ownership only on live Entries.
CREATE VIEW assignable_entries AS
  SELECT id,owner_id FROM entries WHERE deleted_at IS NULL
  WITH CHECK OPTION;

-- Only unresolved historical references are relevant to a manager. Do not
-- expose the binding, migration ledger or already transferred references.
CREATE VIEW unassigned_entry_references AS
  SELECT e.id, c.legacy_sgn, e.legacy_sid, o.sgn, o.sid, o.username, o.provenance,
    encode(o.source_key,'hex') AS key, m.owner_digest
  FROM entries e JOIN collections c ON c.id=e.collection_id
  JOIN legacy_entry_owners o ON o.entry_id=e.id
  LEFT JOIN migration_items m ON m.collection_id=c.id AND m.source=o.source
    AND m.entity='entries' AND m.source_key=o.source_key AND m.outcome='accepted'
  WHERE e.owner_id IS NULL AND e.deleted_at IS NULL AND c.published AND c.archived_at IS NULL
    AND NOT EXISTS (SELECT FROM legacy_entry_transfers WHERE entry_id=e.id);
