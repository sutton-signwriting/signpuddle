-- Bare bookmarks have no Collection key. Include tombstones in collision checks.
CREATE INDEX ON entries (legacy_sid) WHERE legacy_sid IS NOT NULL;

-- Source numbers survive quarantine, including rows without a valid parent.
-- These are snapshot identifiers, not references to application records.
CREATE TABLE legacy_entry_keys (
  sid integer CHECK (sid > 0),
  sgn integer CHECK (sgn > 0),
  ambiguous boolean NOT NULL,
  PRIMARY KEY (sid, sgn)
);
