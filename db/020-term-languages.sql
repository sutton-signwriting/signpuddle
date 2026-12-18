CREATE OR REPLACE VIEW active_terms AS
  SELECT e.collection_id, t.entry_id, t.ordinal, t.term, t.search_key, t.language
  FROM active_entries e JOIN terms t ON t.entry_id=e.id;

CREATE OR REPLACE VIEW public_terms AS
  SELECT t.* FROM active_terms t JOIN public_collections c ON c.id=t.collection_id;
