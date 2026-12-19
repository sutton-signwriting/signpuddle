-- Synthetic consumer only. No grants to the web, local account or import roles.
GRANT SELECT (id,issuer,subject), INSERT (issuer,subject) ON principals TO signpuddle_claims;
GRANT SELECT, INSERT ON claim_bindings TO signpuddle_claims;
GRANT SELECT, UPDATE (disposition) ON pending_grants TO signpuddle_claims;
GRANT SELECT, UPDATE (policy_revision) ON collections TO signpuddle_claims;
GRANT SELECT, INSERT, UPDATE (level,origin,grantor_id,changed_at) ON collection_grants TO signpuddle_claims;
GRANT INSERT ON audit_events TO signpuddle_claims;
GRANT INSERT ON claim_reviews TO signpuddle_claims;
GRANT SELECT, UPDATE (revision) ON migration_items TO signpuddle_claims;
GRANT SELECT ON legacy_entry_owners TO signpuddle_claims;
GRANT SELECT (id,collection_id,legacy_sid,owner_id,deleted_at,revision), UPDATE (owner_id) ON entries TO signpuddle_claims;
-- The Entry FSW check constraint also runs on an ownership-only update.
GRANT SELECT ON iswa_symbols TO signpuddle_claims;
GRANT SELECT, INSERT ON legacy_entry_transfers TO signpuddle_claims;
