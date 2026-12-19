-- Only an unrevised Entry still has its first published attribution.
ALTER TABLE entries ADD COLUMN original_credit text;
UPDATE entries SET original_credit=attribution WHERE revision=1;

CREATE FUNCTION preserve_original_credit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.original_credit := CASE WHEN NEW.revision=1 THEN NEW.attribution END;
  ELSE
    NEW.original_credit := OLD.original_credit;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER preserve_original_credit BEFORE INSERT OR UPDATE OF original_credit ON entries
  FOR EACH ROW EXECUTE FUNCTION preserve_original_credit();

-- No previous values, principal identifiers or audit payloads belong in this projection.
CREATE TABLE entry_revisions (
  entry_id uuid REFERENCES entries ON DELETE CASCADE,
  revision integer CHECK (revision > 0),
  changed_at timestamptz NOT NULL,
  categories text[] NOT NULL,
  imported boolean NOT NULL,
  editor_credit text CHECK (length(editor_credit) BETWEEN 1 AND 200),
  PRIMARY KEY (entry_id, revision)
);

CREATE OR REPLACE VIEW active_entries AS
  SELECT e.id, collection_id, sign, signtext, e.text, source, detail, attribution,
    created_at, updated_at, ARRAY(SELECT term FROM terms WHERE entry_id=e.id ORDER BY ordinal) AS terms,
    topic, original_credit, revision,
    ARRAY(SELECT json_build_object('revision', r.revision, 'changed_at',
        to_char(r.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'imported', r.imported, 'categories', r.categories, 'credit', r.editor_credit)
      FROM entry_revisions r WHERE r.entry_id=e.id ORDER BY r.revision DESC) AS history
  FROM entries e WHERE deleted_at IS NULL;

CREATE OR REPLACE VIEW public_entries AS
  SELECT e.* FROM active_entries e JOIN public_collections c ON c.id=e.collection_id;
