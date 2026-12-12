-- Guard direct database loads as well as application writes.
CREATE TABLE iswa_symbols (symbol text PRIMARY KEY, width integer NOT NULL, height integer NOT NULL);
CREATE FUNCTION valid_fsw(value text, passage boolean) RETURNS boolean
LANGUAGE plpgsql STABLE STRICT AS $$
DECLARE
  part text;
  coords text[];
  bounds text[];
  parts text[] := string_to_array(value, ' ');
BEGIN
  IF length(value) NOT BETWEEN 1 AND 4096 OR
     cardinality(parts) > (CASE WHEN passage THEN 64 ELSE 1 END) OR
     length(value) - length(replace(value, 'S', '')) > 128 THEN RETURN false; END IF;
  FOREACH part IN ARRAY parts LOOP
    IF passage AND part ~ '^S38[789ab][0-5][0-9a-f][0-9]{3}x[0-9]{3}$' THEN
      bounds := NULL;
    ELSIF part ~ '^(A(S[0-9a-f]{5})+)?[BLMR][0-9]{3}x[0-9]{3}(S[0-9a-f]{5}[0-9]{3}x[0-9]{3})+$' THEN
      bounds := regexp_match(part, '[BLMR]([0-9]{3})x([0-9]{3})');
    ELSE RETURN false;
    END IF;
    FOR coords IN SELECT regexp_matches(part, '([0-9]{3})x([0-9]{3})', 'g') LOOP
      IF coords[1]::int NOT BETWEEN 250 AND 749 OR coords[2]::int NOT BETWEEN 250 AND 749
        THEN RETURN false; END IF;
    END LOOP;
    IF bounds IS NOT NULL AND EXISTS (
      SELECT FROM regexp_matches(part, '(S[0-9a-f]{5})([0-9]{3})x([0-9]{3})', 'g') AS m
      LEFT JOIN iswa_symbols ON symbol = m[1]
      WHERE symbol IS NULL OR m[2]::int + width > bounds[1]::int OR m[3]::int + height > bounds[2]::int
    ) THEN RETURN false; END IF;
  END LOOP;
  RETURN NOT EXISTS (
    SELECT FROM regexp_matches(value, 'S[0-9a-f]{5}', 'g') AS m
    WHERE m[1] <> 'S00000' AND NOT EXISTS (SELECT FROM iswa_symbols WHERE symbol = m[1])
  );
END $$;

CREATE TABLE principals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text NOT NULL,
  subject text NOT NULL,
  locale text,
  UNIQUE (issuer, subject)
);

CREATE TABLE entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_id uuid NOT NULL REFERENCES collections,
  legacy_sid integer CHECK (legacy_sid > 0),
  UNIQUE (collection_id, legacy_sid),
  sign text CHECK (valid_fsw(sign, false)),
  signtext text CHECK (valid_fsw(signtext, true)),
  CHECK (sign IS NOT NULL OR signtext IS NOT NULL),
  text text, source text, detail text, attribution text,
  created_by uuid REFERENCES principals,
  updated_by uuid REFERENCES principals,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  deleted_at timestamptz
);
CREATE INDEX ON entries (collection_id, updated_at, id) WHERE deleted_at IS NULL;

CREATE TABLE terms (
  entry_id uuid REFERENCES entries ON DELETE CASCADE,
  ordinal integer CHECK (ordinal >= 0),
  PRIMARY KEY (entry_id, ordinal),
  term text NOT NULL,
  search_key text NOT NULL CHECK (search_key <> ''),
  language text
);
-- PostgreSQL 17 lower() does not perform full Unicode case folding.
CREATE TABLE case_folds (original text PRIMARY KEY, folded text NOT NULL);
CREATE FUNCTION set_term_key() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  whitespace constant text := U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
  SELECT btrim(string_agg(coalesce(folded, original), '' ORDER BY pos), whitespace)
  INTO NEW.search_key
  FROM string_to_table(normalize(NEW.term, NFC), NULL) WITH ORDINALITY AS chars(original, pos)
  LEFT JOIN case_folds USING (original);
  RETURN NEW;
END $$;
CREATE TRIGGER normalize_term BEFORE INSERT OR UPDATE ON terms
  FOR EACH ROW EXECUTE FUNCTION set_term_key();

CREATE INDEX ON terms (search_key text_pattern_ops);
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX ON terms USING gin (search_key gin_trgm_ops);

CREATE VIEW public_entries AS
  SELECT e.id, collection_id, sign, signtext, e.text, source, detail, attribution,
    created_at, updated_at, ARRAY(SELECT term FROM terms WHERE entry_id=e.id ORDER BY ordinal) AS terms
  FROM entries e JOIN public_collections c ON c.id=e.collection_id
  WHERE deleted_at IS NULL;
