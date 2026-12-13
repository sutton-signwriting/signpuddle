CREATE TABLE entry_signs (
  entry_id uuid REFERENCES entries ON DELETE CASCADE,
  field text,
  position integer,
  fsw text NOT NULL,
  PRIMARY KEY (entry_id, field, position)
);
CREATE INDEX ON entry_signs (fsw, entry_id);

CREATE TABLE entry_symbols (
  entry_id uuid,
  field text,
  position integer,
  part text,
  ordinal integer,
  base text COLLATE "C" NOT NULL,
  fill text NOT NULL,
  rotation text NOT NULL,
  x integer, y integer,
  PRIMARY KEY (entry_id, field, position, part, ordinal),
  FOREIGN KEY (entry_id, field, position) REFERENCES entry_signs ON DELETE CASCADE
);
CREATE INDEX ON entry_symbols (base, fill, rotation, part, entry_id, field, position);

CREATE FUNCTION project_signs(e entries) RETURNS void LANGUAGE sql AS $$
  DELETE FROM entry_signs WHERE entry_id=e.id;
  INSERT INTO entry_signs
    SELECT e.id, field, n, token
    FROM (VALUES ('sign', e.sign), ('signtext', e.signtext)) AS fields(field, value),
      string_to_table(value, ' ') WITH ORDINALITY AS passage(token, n)
    WHERE e.deleted_at IS NULL;

  INSERT INTO entry_symbols
    SELECT entry_id, field, position, part, n, m[1], m[2], m[3], m[4]::int, m[5]::int
    FROM entry_signs,
      LATERAL (VALUES ('sequence', substring(fsw FROM '^A((?:S[0-9a-f]{5})+)')),
                      ('spatial', regexp_replace(fsw, '^A(S[0-9a-f]{5})+', ''))) AS parts(part, value),
      regexp_matches(value, 'S(...)(.)(.)(?:([0-9]{3})x([0-9]{3}))?', 'g')
        WITH ORDINALITY AS symbols(m, n)
    WHERE entry_id=e.id;
$$;
REVOKE ALL ON FUNCTION project_signs(entries) FROM PUBLIC;

CREATE FUNCTION refresh_entry_signs() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM project_signs(NEW);
  RETURN NEW;
END $$;
CREATE TRIGGER refresh_signs AFTER INSERT OR UPDATE OF sign, signtext, deleted_at ON entries
  FOR EACH ROW EXECUTE FUNCTION refresh_entry_signs();

CREATE FUNCTION reindex_collection(cid uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e entries;
BEGIN
  PERFORM FROM collections WHERE id=cid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown Collection'; END IF;
  FOR e IN SELECT * FROM entries WHERE collection_id=cid ORDER BY id FOR UPDATE LOOP
    PERFORM project_signs(e);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION reindex_collection(uuid) FROM PUBLIC;
SELECT reindex_collection(id) FROM collections;

CREATE VIEW active_signs AS
  SELECT e.collection_id, s.* FROM active_entries e JOIN entry_signs s ON e.id=s.entry_id;
CREATE VIEW public_signs AS
  SELECT s.* FROM active_signs s JOIN public_collections c ON c.id=s.collection_id;
CREATE VIEW active_symbols AS
  SELECT e.collection_id, s.* FROM active_entries e JOIN entry_symbols s ON e.id=s.entry_id;
CREATE VIEW public_symbols AS
  SELECT s.* FROM active_symbols s JOIN public_collections c ON c.id=s.collection_id;
