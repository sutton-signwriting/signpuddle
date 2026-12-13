CREATE TABLE activity_events (
  entry_id uuid PRIMARY KEY REFERENCES entries,
  date date NOT NULL,
  country text REFERENCES countries,
  region text,
  FOREIGN KEY (country, region) REFERENCES subdivisions,
  CHECK (country IS NOT NULL OR region IS NULL),
  metric text NOT NULL DEFAULT 'new_signs' CHECK (metric = 'new_signs')
);

CREATE TABLE activity_reports (
  date date NOT NULL,
  geographic_code text NOT NULL,
  site text NOT NULL,
  metric text NOT NULL CHECK (metric = 'new_signs'),
  PRIMARY KEY (date, geographic_code, site, metric),
  count bigint NOT NULL CHECK (count BETWEEN 0 AND 9007199254740991),
  generation bigint NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','delivered','retry','credentials','site','invalid','request')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt timestamptz DEFAULT now()
);
