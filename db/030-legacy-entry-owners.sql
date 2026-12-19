-- The existing Entry checkpoint covers content. Pin its independent set of
-- historical references without changing the digest of older imports.
ALTER TABLE migration_items ADD COLUMN owner_digest bytea
  CHECK (entity='entries' AND octet_length(owner_digest)=32 OR owner_digest IS NULL);

CREATE TABLE legacy_entry_owners (
  entry_id uuid REFERENCES entries ON DELETE CASCADE,
  source text NOT NULL CHECK (source='sp20'),
  sgn integer NOT NULL CHECK (sgn>0),
  sid integer NOT NULL CHECK (sid>0),
  source_key bytea NOT NULL CHECK (octet_length(source_key)=32),
  username text COLLATE "C" CHECK (username<>''),
  provenance text NOT NULL CHECK (provenance IN ('spml-usr','reviewed')),
  PRIMARY KEY (entry_id, username)
);
CREATE UNIQUE INDEX ON legacy_entry_owners(entry_id) WHERE provenance='spml-usr';
CREATE INDEX ON legacy_entry_owners(source, username);
