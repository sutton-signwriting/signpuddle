ALTER TABLE entries ADD COLUMN owner_id uuid REFERENCES principals;

-- Web imports also record created_by. Only interactive creation has this
-- per-Entry audit record, even if the Entry has since been edited.
UPDATE entries e SET owner_id=e.created_by
FROM audit_events a
WHERE a.action='entry-create' AND a.result='applied' AND a.revision=1
  AND a.collection_id=e.collection_id AND a.actor_id=e.created_by
  AND a.new_policy->>'entry_id'=e.id::text;

CREATE INDEX ON entries (owner_id, collection_id, id)
  WHERE owner_id IS NOT NULL AND deleted_at IS NULL;

-- Local writer access only. Publication additionally checks any required Site Grant.
CREATE FUNCTION can_edit_entry(access_level integer, current_owner uuid, actor uuid)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT access_level >= 3 OR (access_level >= 1 AND coalesce(current_owner=actor, false))
$$;

-- Restricted signed-in readers need no direct access to entries.
CREATE VIEW active_entry_owners AS
  SELECT id, owner_id FROM entries WHERE owner_id IS NOT NULL AND deleted_at IS NULL;
