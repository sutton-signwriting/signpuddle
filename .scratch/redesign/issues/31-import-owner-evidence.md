# 31: Preserve historical ownership on import

**What to build:** Let a migration operator distinguish still-owned historical work from mere public credit before any claim arrives.

**Blocked by:** [30: Edit owned Entries with View and find Mine](30-owner-edit-and-mine.md)

**Status:** resolved

**User stories:** [Spec 26, 57, 59, 63](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 17 · Coverage, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] Preserve exact trusted historical owner references from the approved offline snapshot separately from display attribution. Carry source, Collection and Entry identity and checkpoint provenance through conversion, dry run and apply. Preserve the original sp20 usr value separately only when it is trustworthy as ownership evidence.
- [x] Support multiple references for the same Entry without duplicate effects. Leave unknown, inconsistent or ambiguous evidence inactive for review. Never derive ownership from editable attribution or CSV and JSON uploads.
- [x] Protect local changes, prior transfers, original credit, numeric legacy IDs and exact case, whitespace and Unicode on replay. Keep input read-only and report safe totals only.

## Test requirements

Run synthetic snapshot conversion and CLI import twice with colliding sid values, exact-name variants, missing provenance and a local edit. Inspect protected records, unchanged display credit and absence of grants or secrets in output.

Use synthetic data only and isolate all test services. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for historical ownership evidence provenance, replay safety, and privacy boundaries. Starting commit `abd5e191f19b213596051836bfa420f14750ad33`.
- The first failing assertion in `test/import.test.js` found no ownership review total for an attribution-only snapshot. The converter now requires explicit operator approval to treat original `usr` values as evidence with `--trust-usr`. Two conversions, dry runs, applies and reconciliations preserve exact names on colliding numeric IDs. Tests compare snapshot bytes, protected references, public credit, checkpoint identity and revision, and verify no principals, bindings or grants were created.
- The restricted importer tests cover exact case, whitespace, composed and decomposed Unicode, duplicate references, multiple aliases and a private name beyond the display limit. Missing provenance, malformed text, mismatched checkpoints, ambiguous originals, orphan references and duplicate source identities cannot establish ownership. Assertions check safe CLI output, unchanged source and previous snapshot, and absence of private references from public Entry pages.
- Replay tests preserve local edits, a prior transfer, original credit and the last valid checkpoint on a partial Collection. An evidence-only backfill is audited without changing the Entry revision, Collection content revision, media generation or previous Static Export.
- `test/web-import.test.js` submits forged JSON ownership and CSV attribution through approval and the worker. Neither writes owner evidence or changes ownership. `test/nexus-release.test.js` verifies that web, worker and activity roles cannot read or insert references or read the ownership digest.
- `/code-review` of `7a04167` identified missing duplicate-ID coverage, duplicated checkpoint and sorting rules, snapshot-wide memory use, publication changes during backfill and rejection of long trusted names. A separate failing replay test demonstrated a checkpoint advance on an unpublished Collection. `21c5ece` addressed these issues. All 21 focused importer tests passed (exit 0).
- The final Standards and Spec reviews each reported zero outstanding findings. `npm run check:ticket -- abd5e191f19b213596051836bfa420f14750ad33` passed lint, typechecking, build and all 665 serial tests (exit 0). No failures, cancellations, skips or todos. Node emitted SQLite and MockTimers experimental warnings. The suite logged two `Session cleanup unavailable` messages. All four adjacent Translate and SignMaker browser cases passed again in isolation without those messages (exit 0). `git diff --check` passed.
- Tests used synthetic data and isolated services. Deployment requires migration 030 and reapplying `db/import-grants.sql` for the offline operator. No live import, grant activation or deployment was performed.
