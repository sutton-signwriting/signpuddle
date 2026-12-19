-- A completed authentication challenge invalidates outstanding reviews.
-- Background credential rotation leaves the authorization revision alone.
ALTER TABLE partner_sessions ADD COLUMN authorization_revision integer NOT NULL DEFAULT 0;
ALTER TABLE local_sessions ADD COLUMN authorization_revision integer NOT NULL DEFAULT 0;
