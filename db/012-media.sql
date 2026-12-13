ALTER TABLE collections ADD COLUMN media_generation uuid NOT NULL DEFAULT gen_random_uuid();

CREATE TABLE media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES entries,
  object_key uuid NOT NULL UNIQUE,
  mime text NOT NULL CHECK (mime IN ('image/png','image/gif','image/jpeg','video/mp4')),
  size integer NOT NULL CHECK (size BETWEEN 1 AND CASE WHEN mime='video/mp4' THEN 50000000 ELSE 10000000 END),
  sha256 bytea NOT NULL CHECK (octet_length(sha256)=32),
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  position integer NOT NULL CHECK (position > 0),
  uploader uuid NOT NULL REFERENCES principals,
  state text NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','damaged','deleted')),
  legacy_attachment text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(entry_id, position),
  UNIQUE(entry_id, legacy_attachment)
);

CREATE VIEW public_media AS
  SELECT m.entry_id, m.id, m.mime, m.filename, m.position, c.media_generation
  FROM media m JOIN public_entries e ON e.id=m.entry_id
  JOIN collections c ON c.id=e.collection_id WHERE m.state='ready';

-- A missing or mismatched mount must never count as successful withdrawal.
CREATE TABLE media_installation (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO media_installation DEFAULT VALUES;
