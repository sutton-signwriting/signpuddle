# 17: Migrate a legacy Collection with a replayable CLI

**Goal:** Let an operator rehearse, apply and reconcile a legacy Puddle migration without modifying the source.

**Blocked by:** [11: Search by symbol, sign and FSW query](11-search-symbols-signs-and-queries.md), [16: Attach media and enforce visibility on downloads](16-attach-and-serve-media.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Legacy migration](../../../docs/spec.md#legacy-migration)

## Acceptance Criteria

- [ ] Provide `signpuddle-import` with dry run, per-Collection selection, apply, resume and reconciliation. Parse approved read-only snapshots without executing PHP or external entities.
- [ ] Preserve numeric sgn and scoped sid, metadata, timestamps, attribution, terms, FSW and media checksums. Generate reviewed UI Catalog seeds and a legacy UI map. Build search projections.
- [ ] Read only the authorized `puddleuser` projection, mapping exact usernames and levels 0–5 to pending grants. Import no account credentials. Keep uncertain policies closed.
- [ ] Use source identities and digests to skip unchanged rows, protect local edits and quarantine invalid or ambiguous data. Report safe totals and keep incomplete imports unpublished.

## Verification notes

Use only invented snapshots including two Collections sharing a sid, duplicate rows, invalid FSW and attachments. Prove dry-run isolation, interruption recovery, identical replay, changed input conflict and reconciliation with no sensitive output.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
