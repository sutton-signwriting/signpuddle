ALTER TABLE entries ADD COLUMN topic text
  CHECK (length(topic) BETWEEN 1 AND 100 AND topic = btrim(topic) AND topic !~ '[[:cntrl:]]');

CREATE OR REPLACE VIEW active_entries AS
  SELECT e.id, collection_id, sign, signtext, e.text, source, detail, attribution,
    created_at, updated_at, ARRAY(SELECT term FROM terms WHERE entry_id=e.id ORDER BY ordinal) AS terms,
    topic
  FROM entries e WHERE deleted_at IS NULL;

CREATE OR REPLACE VIEW public_entries AS
  SELECT e.* FROM active_entries e JOIN public_collections c ON c.id=e.collection_id;
