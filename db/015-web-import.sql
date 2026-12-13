CREATE TABLE jobs (
  id uuid PRIMARY KEY,
  kind text NOT NULL DEFAULT 'import',
  collection_id uuid NOT NULL REFERENCES collections,
  actor_id uuid NOT NULL REFERENCES principals,
  session_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('create','update')),
  format text NOT NULL CHECK (format IN ('csv','json')),
  encoding text NOT NULL CHECK (encoding IN ('FSW','SWU')),
  request_key uuid NOT NULL,
  UNIQUE (collection_id, kind, mode, request_key),
  input_digest text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease uuid,
  lease_until timestamptz,
  progress integer NOT NULL DEFAULT 0,
  total integer,
  digest text,
  revision integer,
  policy_revision integer,
  error_row integer,
  error_field text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cleaned_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Insert private chunks before enqueue, in the same transaction.
CREATE TABLE import_inputs (
  job_id uuid REFERENCES jobs DEFERRABLE INITIALLY DEFERRED,
  ordinal integer,
  data bytea NOT NULL CHECK (octet_length(data) <= 262144),
  PRIMARY KEY (job_id, ordinal)
);

CREATE INDEX jobs_pending ON jobs (available_at) WHERE status IN ('queued','running');
CREATE TABLE import_rows (
  job_id uuid REFERENCES jobs,
  ordinal integer,
  payload text NOT NULL,
  PRIMARY KEY (job_id, ordinal)
);
CREATE INDEX jobs_retention ON jobs (updated_at) WHERE cleaned_at IS NULL;
