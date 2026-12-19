-- Assign existing rows and future inserts from one non-cycling sequence.
ALTER TABLE entries ADD COLUMN entry_reference bigint
  GENERATED ALWAYS AS IDENTITY (MAXVALUE 9999999999999999) UNIQUE
  CHECK (entry_reference BETWEEN 1 AND 9999999999999999);
