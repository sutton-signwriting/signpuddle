-- One checkpoint per logical record. Terms and attachments share the Entry revision.
CREATE TABLE migration_items (
  source text NOT NULL DEFAULT 'sp20',
  collection_id uuid REFERENCES collections,
  entity text CHECK (entity IN ('collections','entries','grants')),
  source_key bytea CHECK (octet_length(source_key)=32),
  digest bytea NOT NULL CHECK (octet_length(digest)=32),
  revision integer NOT NULL CHECK (revision > 0),
  outcome text NOT NULL DEFAULT 'accepted',
  PRIMARY KEY (source,collection_id,entity,source_key)
);

ALTER TABLE audit_events ALTER COLUMN actor_id DROP NOT NULL,
  ADD COLUMN operator_name text,
  ADD CHECK ((actor_id IS NOT NULL AND operator_name IS NULL) OR
    (actor_id IS NULL AND action='legacy-import' AND operator_name IS NOT NULL));

CREATE TABLE pending_grants (
  collection_id uuid REFERENCES collections,
  source text,
  username text COLLATE "C" CHECK (username <> ''),
  level smallint NOT NULL CHECK (level BETWEEN 1 AND 5),
  disposition text NOT NULL DEFAULT 'pending',
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  PRIMARY KEY (collection_id,source,username)
);

-- An offline import has an audited database operator, no interactive uploader.
ALTER TABLE media ALTER COLUMN uploader DROP NOT NULL,
  ADD CHECK (uploader IS NOT NULL OR legacy_attachment IS NOT NULL);

CREATE TABLE legacy_catalogs (
  ui integer PRIMARY KEY CHECK (ui > 0),
  locale text NOT NULL,
  messages jsonb NOT NULL,
  digest bytea CHECK (octet_length(digest)=32)
);
CREATE VIEW legacy_ui AS SELECT ui,locale FROM legacy_catalogs;

ALTER TABLE collections ADD COLUMN policy_review boolean NOT NULL DEFAULT false;
