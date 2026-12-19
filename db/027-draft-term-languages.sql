-- Preserve the ordered spellings and language tags observed by the editor.
-- Older drafts without a snapshot still use the current Entry's tags.
ALTER TABLE drafts ADD COLUMN term_context jsonb;
ALTER TABLE draft_recoveries ADD COLUMN term_context jsonb;
