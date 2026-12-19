-- Run with psql as the database owner after migration, with writers stopped.
\set ON_ERROR_STOP on
BEGIN;
DO $$
BEGIN
  IF current_database() NOT IN ('signpuddle', 'signpuddle_test')
    OR current_user <> current_database() || '_owner' THEN
    RAISE EXCEPTION 'Wrong SignPuddle database or owner';
  END IF;
END $$;
SELECT current_database() AS db, current_database() || '_web' AS web,
  current_database() || '_worker' AS worker, current_database() || '_activity' AS activity \gset

REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO :"web", :"worker", :"activity";
GRANT USAGE ON SCHEMA public TO :"web", :"worker", :"activity";
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"web", :"worker", :"activity";

GRANT SELECT ON public_collections, public_entries, public_terms, public_signs, public_symbols,
  public_media, public_exports, legacy_ui, legacy_entry_keys, subdivisions, active_signs, active_symbols, active_entry_owners TO :"web";
GRANT SELECT, INSERT, DELETE, UPDATE (entries) ON visit_bookmarks TO :"web";
GRANT SELECT, INSERT, DELETE ON saved_entries TO :"web";
GRANT SELECT, INSERT, DELETE ON auth_transactions, partner_choices TO :"web";
GRANT SELECT, INSERT, DELETE, UPDATE (state_digest, channel, expires_at) ON login_windows TO :"web";
GRANT INSERT, UPDATE (locale) ON principals TO :"web";
GRANT INSERT, DELETE, UPDATE (recent_auth_time, authorization_revision, additional_sids, last_activity, first_activity,
  refresh_ciphertext, access_token, access_expires_at,
  save_entry, save_path, save_confirmation, save_expires_at) ON partner_sessions TO :"web";
GRANT INSERT, UPDATE (closing_at, grant_cache) ON partner_session_status TO :"web";
GRANT SELECT, INSERT, DELETE, UPDATE (expires_at) ON partner_ended_sessions TO :"web";
GRANT INSERT, UPDATE (name, description, kind, icon, language, country, region, public_level,
  registered_level, policy_revision, archived_at, media_generation) ON collections TO :"web";
GRANT INSERT, UPDATE, DELETE ON collection_grants TO :"web";
GRANT SELECT, INSERT, DELETE ON grant_reviews, collection_settings_forms TO :"web";
GRANT SELECT, INSERT, UPDATE (fields), DELETE ON collection_creation_forms TO :"web";
GRANT INSERT, DELETE ON alphabet_mappings TO :"web";
GRANT SELECT, INSERT, UPDATE, DELETE ON drafts, draft_recoveries TO :"web";
GRANT INSERT (entry_id, object_key, mime, size, sha256, filename, uploader, position),
  UPDATE (id, object_key, mime, size, sha256, filename, uploader, updated_at, state) ON media TO :"web";
GRANT INSERT ON jobs, import_inputs, activity_events TO :"web";

-- Approval and publication recheck the session and Collection under row locks.
GRANT SELECT ON principals, partner_sessions, partner_session_status, collections, collection_grants,
  public_alphabet, alphabet_mappings, active_entries, active_terms, iswa_symbols, case_folds,
  media_installation, media TO :"web", :"worker";
GRANT UPDATE (content_revision) ON collections TO :"web", :"worker";
GRANT SELECT, INSERT (sign, signtext, text, source, detail, attribution, topic, created_by, updated_by, collection_id),
  UPDATE (sign, signtext, text, source, detail, attribution, topic, updated_by, updated_at, revision) ON entries TO :"web", :"worker";
GRANT INSERT (owner_id), UPDATE (deleted_at) ON entries TO :"web";
GRANT SELECT, UPDATE (owner_id) ON assignable_entries TO :"web";
GRANT SELECT ON unassigned_entry_references TO :"web";
GRANT INSERT ON entry_revisions TO :"web", :"worker";
GRANT SELECT, INSERT, DELETE ON terms TO :"web", :"worker";
GRANT INSERT ON audit_events TO :"web", :"worker";
GRANT SELECT, INSERT, DELETE, UPDATE (revision, status, attempts, progress, failure, available_at,
  lease, lease_until, generation, manifest) ON exports TO :"web", :"worker";
GRANT UPDATE (private_file) ON exports TO :"worker";
GRANT SELECT, UPDATE (status, attempts, progress, updated_at, available_at) ON jobs TO :"web", :"worker";
GRANT UPDATE (session_id, approval_marker) ON jobs TO :"web";
GRANT UPDATE (lease, lease_until, cleaned_at, digest, total, revision, policy_revision,
  error_row, error_field) ON jobs TO :"worker";
GRANT SELECT (job_id), DELETE ON import_inputs TO :"web";
GRANT SELECT, DELETE ON import_inputs TO :"worker";
GRANT SELECT ON import_rows TO :"web", :"worker";
GRANT INSERT, DELETE ON import_rows TO :"worker";
-- FOR UPDATE and FOR SHARE need an update privilege on at least one column.
GRANT UPDATE (last_activity) ON partner_sessions TO :"worker";
GRANT UPDATE (grant_cache) ON partner_session_status TO :"worker";
GRANT UPDATE (exports_enabled) ON media_installation TO :"worker";

GRANT SELECT ON activity_events TO :"activity";
GRANT SELECT, INSERT, UPDATE ON activity_reports TO :"activity";

-- The isolated listener is optional. Existing unpaired deployments need no role.
SELECT current_database() || '_claims' AS claims,
  to_regrole(current_database() || '_claims') IS NOT NULL AS has_claims \gset
\if :has_claims
GRANT CONNECT ON DATABASE :"db" TO :"claims";
GRANT USAGE ON SCHEMA public TO :"claims";
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"claims";
\ir ../db/claim-grants.sql
\endif

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY[current_database() || '_web', current_database() || '_worker',
                            current_database() || '_activity', current_database() || '_claims'] LOOP
    CONTINUE WHEN to_regrole(r) IS NULL;
    IF has_schema_privilege(r, 'public', 'CREATE') OR has_database_privilege(r, current_database(), 'CREATE,TEMP')
      OR has_table_privilege(r, 'schema_migrations', 'UPDATE')
      OR EXISTS (SELECT FROM pg_roles WHERE rolname=r AND
        (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin))
      OR EXISTS (SELECT FROM pg_auth_members WHERE member=r::regrole) THEN
      RAISE EXCEPTION 'Unsafe runtime role %', r;
    END IF;
  END LOOP;
END $$;
COMMIT;
