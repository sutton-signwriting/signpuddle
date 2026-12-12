# 20: Publish complete exports and protect private downloads

**Goal:** Let readers obtain consistent Collection data and SignMaker mappings while each rebuild runs in the background.

**Blocked by:** [14: Translate phrases and fingerspell unknown words](14-translate-and-fingerspell.md), [19: Import CSV and JSON through a background job](19-import-csv-and-json.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Exports](../../../docs/spec.md#exports)

## Acceptance Criteria

- [ ] Queue and coalesce public CSV, JSON, SignMaker dictionary and alphabet JSON builds on change and manual refresh. Generate deterministic artifacts from one snapshot with revision and checksums.
- [ ] Verify and atomically switch the complete generation outside the app tree. Let nginx serve stable URLs. Retain the previous eligible files on failure and reject stale publications.
- [ ] On restriction or deletion withdraw public artifacts and prevent old generation access. Stream private CSV/JSON behind current authorization, using private async preparation for slow jobs and rechecking download rights.
- [ ] Preserve terms, passages and safe metadata across interchange. Exclude internal identities, grants, drafts, storage secrets and executable data.

## Verification notes

Round-trip CSV and JSON with quotes, newlines, Unicode and formula-like terms. Consume dictionary and alphabet alternatives with the tool adapter. Fetch during a failed rebuild, a stale-worker race and a public-to-private change, including old URLs.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
