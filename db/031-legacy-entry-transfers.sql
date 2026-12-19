-- All historical references to an Entry share one effect, even if a later
-- reassignment removes the owner. The revision identifies the work at transfer.
CREATE TABLE legacy_entry_transfers (
  entry_id uuid PRIMARY KEY REFERENCES entries,
  binding_id uuid NOT NULL REFERENCES claim_bindings,
  revision integer NOT NULL CHECK (revision > 0)
);
