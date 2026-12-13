ALTER TABLE collections ADD COLUMN require_site_grant boolean NOT NULL DEFAULT false;
ALTER TABLE entries ADD UNIQUE (collection_id, id);

CREATE TABLE drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES principals,
  collection_id uuid NOT NULL REFERENCES collections,
  entry_id uuid,
  FOREIGN KEY (collection_id, entry_id) REFERENCES entries (collection_id, id),
  UNIQUE NULLS NOT DISTINCT (owner_id, collection_id, entry_id),
  base_revision integer CHECK (base_revision > 0),
  CHECK ((entry_id IS NULL) = (base_revision IS NULL)),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 131072),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ON drafts (owner_id, updated_at);

-- A binding outlives the session and the draft revision it observed.
-- Neither a replaced draft nor a late form can overwrite its successor.
CREATE TABLE draft_recoveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  binding_digest bytea UNIQUE NOT NULL,
  owner_id uuid NOT NULL REFERENCES principals,
  collection_id uuid NOT NULL REFERENCES collections,
  entry_id uuid,
  FOREIGN KEY (collection_id, entry_id) REFERENCES entries (collection_id, id),
  base_revision integer CHECK (base_revision > 0),
  CHECK ((entry_id IS NULL) = (base_revision IS NULL)),
  draft_id uuid,
  draft_revision integer CHECK (draft_revision > 0),
  CHECK ((draft_id IS NULL) = (draft_revision IS NULL)),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '8 days',
  consumed_at timestamptz,
  payload jsonb CHECK (octet_length(payload::text) <= 131072),
  CHECK ((consumed_at IS NULL) = (payload IS NULL))
);
CREATE INDEX ON draft_recoveries (expires_at) WHERE consumed_at IS NULL;
CREATE INDEX ON draft_recoveries (owner_id, collection_id, entry_id) WHERE consumed_at IS NOT NULL;
