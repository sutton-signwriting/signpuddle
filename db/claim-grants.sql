-- Synthetic consumer only. No grants to the web, local account or import roles.
GRANT SELECT (id,issuer,subject), INSERT (issuer,subject) ON principals TO signpuddle_claims;
GRANT SELECT, INSERT ON claim_bindings TO signpuddle_claims;
GRANT SELECT, UPDATE (disposition) ON pending_grants TO signpuddle_claims;
GRANT SELECT, UPDATE (policy_revision) ON collections TO signpuddle_claims;
GRANT SELECT, INSERT, UPDATE (level,changed_at) ON collection_grants TO signpuddle_claims;
GRANT INSERT ON audit_events TO signpuddle_claims;
GRANT INSERT ON claim_reviews TO signpuddle_claims;
GRANT SELECT ON prior_grants TO signpuddle_claims;
GRANT SELECT, UPDATE (revision) ON migration_items TO signpuddle_claims;
