ALTER TABLE auth_transactions ADD COLUMN save_expires_at timestamptz
  CHECK (save_expires_at IS NULL OR intent='sign-in');

-- The session row supplies the verified principal and serializes confirmation with logout.
ALTER TABLE partner_sessions
  ADD COLUMN save_entry uuid,
  ADD COLUMN save_path text,
  ADD COLUMN save_confirmation uuid,
  ADD COLUMN save_expires_at timestamptz,
  ADD CHECK (num_nonnulls(save_entry, save_path, save_confirmation, save_expires_at) IN (0, 4));
