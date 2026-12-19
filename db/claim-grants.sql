-- The receiver has its own role in each database. Bindings and audits are append-only.
GRANT SELECT (id,issuer,subject), INSERT (issuer,subject) ON principals TO :"claims";
GRANT SELECT, INSERT ON claim_bindings TO :"claims";
GRANT SELECT, UPDATE (disposition) ON pending_grants TO :"claims";
GRANT SELECT, UPDATE (policy_revision) ON collections TO :"claims";
GRANT SELECT, INSERT, UPDATE (level,origin,grantor_id,changed_at) ON collection_grants TO :"claims";
GRANT INSERT ON audit_events TO :"claims";
GRANT INSERT ON claim_reviews TO :"claims";
GRANT SELECT, UPDATE (revision) ON migration_items TO :"claims";
GRANT SELECT ON legacy_entry_owners TO :"claims";
GRANT SELECT (id,collection_id,legacy_sid,owner_id,deleted_at,revision), UPDATE (owner_id) ON entries TO :"claims";
-- The Entry FSW check constraint also runs on an ownership-only update.
GRANT SELECT ON iswa_symbols TO :"claims";
GRANT SELECT, INSERT ON legacy_entry_transfers TO :"claims";
