# 31: Preserve historical ownership on import

**What to build:** Let a migration operator distinguish still-owned historical work from mere public credit before any claim arrives.

**Blocked by:** [30: Edit owned Entries with View and find Mine](30-owner-edit-and-mine.md)

**Status:** ready-for-agent

**User stories:** [Spec 26, 57, 59, 63](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 17 · Coverage, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] Preserve exact trusted historical owner references from the approved offline snapshot separately from display attribution. Carry source, Collection and Entry identity and checkpoint provenance through conversion, dry run and apply. Preserve the original sp20 usr value separately only when it is trustworthy as ownership evidence.
- [ ] Support multiple references for the same Entry without duplicate effects. Leave unknown, inconsistent or ambiguous evidence inactive for review. Never derive ownership from editable attribution or CSV and JSON uploads.
- [ ] Protect local changes, prior transfers, original credit, numeric legacy IDs and exact case, whitespace and Unicode on replay. Keep input read-only and report safe totals only.

## Test requirements

Run synthetic snapshot conversion and CLI import twice with colliding sid values, exact-name variants, missing provenance and a local edit. Inspect protected records, unchanged display credit and absence of grants or secrets in output.

Use synthetic data only and isolate all test services. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
