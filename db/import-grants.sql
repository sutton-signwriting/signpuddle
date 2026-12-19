-- Dedicated offline operator role. Keep separate from web and worker roles.
GRANT SELECT ON media_installation, active_entries, iswa_symbols, case_folds TO signpuddle_import;
GRANT SELECT, INSERT, UPDATE ON collections, entries, media, migration_items, legacy_catalogs TO signpuddle_import;
GRANT SELECT, INSERT, DELETE ON terms TO signpuddle_import;
GRANT SELECT, INSERT, UPDATE, DELETE ON pending_grants TO signpuddle_import;
GRANT INSERT ON entry_revisions, audit_events TO signpuddle_import;
GRANT SELECT, INSERT, UPDATE, DELETE ON exports TO signpuddle_import;
GRANT SELECT, INSERT, UPDATE ON legacy_entry_keys TO signpuddle_import;
GRANT SELECT ON public_alphabet TO signpuddle_import;
GRANT SELECT, INSERT ON alphabet_mappings TO signpuddle_import;
GRANT SELECT, INSERT ON legacy_entry_owners TO signpuddle_import;
