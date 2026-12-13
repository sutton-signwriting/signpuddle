CREATE VIEW public_terms AS
  SELECT e.collection_id, t.entry_id, t.ordinal, t.term, t.search_key
  FROM public_entries e JOIN terms t ON t.entry_id=e.id;
