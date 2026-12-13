ALTER TABLE principals ADD UNIQUE (issuer,id);

CREATE TABLE claim_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text NOT NULL,
  source text NOT NULL CHECK (source='sp20'),
  username text COLLATE "C" NOT NULL CHECK (username <> ''),
  principal_id uuid NOT NULL,
  evidence text COLLATE "C" NOT NULL CHECK (evidence <> ''),
  bound_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (issuer,principal_id) REFERENCES principals(issuer,id),
  UNIQUE (issuer,source,username),
  UNIQUE (issuer,evidence)
);

CREATE INDEX pending_claims ON pending_grants(source,username) WHERE disposition='pending';

-- A verified claim has an operator and evidence, no interactive grantor.
ALTER TABLE collection_grants ALTER COLUMN grantor_id DROP NOT NULL,
  ADD CHECK ((grantor_id IS NULL) = (origin='legacy-claim'));

ALTER TABLE audit_events DROP CONSTRAINT audit_events_check,
  ADD COLUMN binding_id uuid REFERENCES claim_bindings,
  ADD CHECK (
    (actor_id IS NOT NULL AND operator_name IS NULL AND binding_id IS NULL) OR
    (actor_id IS NULL AND operator_name IS NOT NULL AND (
      (action='legacy-import' AND binding_id IS NULL) OR
      (action='legacy-claim' AND binding_id IS NOT NULL)
    ))
  );

CREATE TABLE claim_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_digest bytea NOT NULL UNIQUE CHECK (octet_length(delivery_digest)=32),
  reason text NOT NULL,
  binding_id uuid REFERENCES claim_bindings,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- A missing grant with history is a revocation, even for a second username.
CREATE VIEW prior_grants AS
  SELECT collection_id, new_policy->'grant'->>'principal_id' AS principal_id
  FROM audit_events WHERE result='applied' AND new_policy ? 'grant';
CREATE INDEX prior_grant_lookup ON audit_events (collection_id, (new_policy->'grant'->>'principal_id'))
  WHERE result='applied' AND new_policy ? 'grant';
