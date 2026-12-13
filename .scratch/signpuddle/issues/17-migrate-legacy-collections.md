# 17: Migrate a legacy Collection with a replayable CLI

**Goal:** Let an operator rehearse, apply and reconcile a legacy Puddle migration without modifying the source.

**Blocked by:** [11: Search by symbol, sign and FSW query](11-search-symbols-signs-and-queries.md), [16: Attach media and enforce visibility on downloads](16-attach-and-serve-media.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — data-integrity-critical idempotent legacy SQLite importer and reconciliation)

**Model tier recommendation:** astra-high

**Spec:** [Legacy migration](../../../docs/spec.md#legacy-migration)

## Acceptance Criteria

- [x] Provide `signpuddle-import` with dry run, per-Collection selection, apply, resume and reconciliation. Parse approved read-only snapshots without executing PHP or external entities.
- [x] Preserve numeric sgn and scoped sid, metadata, timestamps, attribution, terms, FSW and media checksums. Generate reviewed UI Catalog seeds and a legacy UI map. Build search projections.
- [x] Read only the authorized `puddleuser` projection, mapping exact usernames and levels 0–5 to pending grants. Import no account credentials. Keep uncertain policies closed.
- [x] Use source identities and digests to skip unchanged rows, protect local edits and quarantine invalid or ambiguous data. Report safe totals and keep incomplete imports unpublished.

## Verification notes

Use only invented snapshots including two Collections sharing a sid, duplicate rows, invalid FSW and attachments. Prove dry-run isolation, interruption recovery, identical replay, changed input conflict and reconciliation with no sensitive output.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

Implemented in `a24e962`, reviewed against `70202f9` and corrected in `d6e5eb4`.
Ran `npm run typecheck`, `npm run build && node --test test/import.test.js test/browse.test.js`, focused importer tests and `npm test`. The final suite passed all 184 tests, including 11 importer tests, on Node 22.22.1 and disposable PostgreSQL 17 with a dedicated non-owner import role.

- Invented SQLite snapshots covered read-only rehearsal, isolation by sgn, repeated sid, attribution, timestamps, term order, sign projections, exact grant levels, reviewed Catalog seeds and an HTTP locale lookup.
- A forced failure on the second Collection tested restart from the first commit. Replays covered identical and changed data, edited targets, local withdrawal, grant revocation, absent records, ambiguous rows, invalid FSW, invalid and damaged media, checksums and public path withdrawal. CLI output checks used synthetic markers.
- The accepted snapshot format is the six-table SQLite export in README.md. Apply migration 013, the operator grants and the web view grant there. Verify the export process, permissions, storage capacity, final reconciliation and reviewed policies during staging and cutover under tickets 23 and 24. No production data, backups or live services were used. Verified claim binding remains separate under ticket 18.

## Standards

The review found four compliance issues and three maintainability concerns.

- SQLite text decoding truncated embedded NUL before whole-input validation. Oversized integers aborted reads. The importer now checks raw UTF-8 and validates integer bounds in SQLite.
- Rejected parents could omit or double-count dependent rows. Each affected row is now counted once.
- Extra pending grants without checkpoints could pass reconciliation. The importer now compares destination identities against the projection.
- Policy audits now include old and new geography, levels and publication state.
- Shared replay classification replaced duplicate Catalog decisions. The import now groups run state and represents blocked targets explicitly instead of overloading revisions.

## Spec

The review found five issues and no material scope additions.

- Reconciliation omitted terms under rejected Entries and could double-count attachments. It also missed unexpected pending grants. Both now have regression tests.
- Quarantine dropped references beyond 100 rejections. Reports now retain all safe references.
- Embedded NUL could map an invalid tag to a real Collection, and large integers could abort the operation. Synthetic regression tests verify rejection of both.

Review totals were seven standards findings and five spec findings. The highest risk in both reviews was assigning a pending grant to the wrong Collection through truncated text. Both reviews' findings are addressed.
