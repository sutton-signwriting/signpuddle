-- pg_restore loads Entries with an empty search_path. The CHECK constraint
-- must still be able to read the already restored ISWA inventory.
ALTER FUNCTION valid_fsw(text, boolean) SET search_path = pg_catalog, public, pg_temp;
