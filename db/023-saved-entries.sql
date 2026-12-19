CREATE TABLE saved_entries (
  principal_id uuid REFERENCES principals ON DELETE CASCADE,
  entry_id uuid REFERENCES entries ON DELETE CASCADE,
  PRIMARY KEY (principal_id, entry_id)
);
CREATE INDEX ON saved_entries (entry_id);
