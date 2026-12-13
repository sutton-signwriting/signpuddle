CREATE TABLE alphabet_mappings (
  collection_id uuid NOT NULL,
  character_key text NOT NULL CHECK (character_key <> ''),
  ordinal integer NOT NULL CHECK (ordinal > 0),
  entry_id uuid NOT NULL,
  PRIMARY KEY (collection_id, character_key, ordinal),
  UNIQUE (collection_id, character_key, entry_id),
  FOREIGN KEY (collection_id, entry_id) REFERENCES entries (collection_id, id) ON DELETE CASCADE
);

CREATE VIEW public_alphabet AS
  SELECT m.* FROM alphabet_mappings m JOIN public_entries e
    ON (e.collection_id, e.id) = (m.collection_id, m.entry_id)
  WHERE e.sign IS NOT NULL;
