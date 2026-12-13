-- Bare bookmarks have no Collection key. Include tombstones in collision checks.
CREATE INDEX ON entries (legacy_sid) WHERE legacy_sid IS NOT NULL;
