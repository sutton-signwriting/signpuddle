CREATE TABLE countries (code text PRIMARY KEY);
CREATE TABLE subdivisions (
  country text REFERENCES countries,
  code text,
  name text NOT NULL,
  PRIMARY KEY (country, code)
);

CREATE TABLE collections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_sgn integer UNIQUE CHECK (legacy_sgn > 0),
  name text NOT NULL CHECK (btrim(name) <> ''),
  description text NOT NULL DEFAULT '',
  kind text NOT NULL CHECK (kind IN ('dictionary','literature','encyclopedia')),
  icon text NOT NULL CHECK (icon IN ('📘','📚','🌐')),
  language text NOT NULL CHECK (btrim(language) <> '' AND char_length(language) <= 100 AND language !~ '[[:cntrl:]]'),
  country text NOT NULL REFERENCES countries,
  region text,
  FOREIGN KEY (country, region) REFERENCES subdivisions,
  public_level smallint NOT NULL DEFAULT 0 CHECK (public_level IN (0,1)),
  registered_level smallint NOT NULL DEFAULT 0 CHECK (registered_level BETWEEN 0 AND 3),
  CHECK (public_level = 1 OR registered_level = 0),
  policy_revision integer NOT NULL DEFAULT 1 CHECK (policy_revision > 0),
  content_revision integer NOT NULL DEFAULT 1 CHECK (content_revision > 0),
  published boolean NOT NULL DEFAULT false,
  archived_at timestamptz
);

CREATE INDEX ON collections (country) WHERE archived_at IS NULL;
CREATE INDEX ON collections (region) WHERE archived_at IS NULL;
CREATE INDEX ON collections (kind) WHERE archived_at IS NULL;
CREATE INDEX ON collections (language) WHERE archived_at IS NULL;

CREATE VIEW public_collections AS
  SELECT id, c.name, description, kind, icon, language, c.country, region, s.name AS region_name
  FROM collections c LEFT JOIN subdivisions s ON (s.country, s.code) = (c.country, c.region)
  WHERE public_level = 1 AND published AND archived_at IS NULL;
