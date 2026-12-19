# 33: Transfer still-owned Entries on a claim

**What to build:** Let a returning contributor edit an imported Entry through ordinary controls after verified restoration.

**Blocked by:** [31: Preserve historical ownership on import](31-import-owner-evidence.md), [32: Restore each Collection’s highest historical grant](32-restore-historical-grants.md)

**Status:** resolved

**User stories:** [Spec 15, 57–60, 63](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 18 · Collection `37a27c8`, 20 · Split Entry `3f5d433`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] In the verified consumer transaction resolve the issuer and subject once. Transfer only Entries whose trusted current historical ownership matches the exact name, even where that name has no grant. Preserve prior reassignment and original attribution.
- [x] Deduplicate overlapping references and record a durable effect and audit with the binding and any grant changes. Serialize with other claims, import and manual ownership changes. Keep inactive resources hidden.
- [x] Show restored work in Mine and allow editing with View and applicable site privileges. Keep imported Split Entries free of prompts, links and banners for historical linking. An original public credit alone must never unlock Edit.

## Test requirements

Combine synthetic import, claim and writer requests. Check overlapping names, casing, existing reassignment, missing View, missing Site Grant, and two owners racing. Fail an audit and prove no partial binding, transfer or grant survives.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for transactional Entry ownership transfer, deduplication, and race/audit atomicity. Starting commit `9da6c89c3dd8b8f2e106d86a3755b2c11db85e05`.
- The first failing assertion in `test/legacy-claims.test.js` found no owner after a verified claim with exact historical evidence and no Collection Grant. Restricted CLI import and signed deliveries now verify the issuer and subject, unchanged original credit, attribution and Entry revision, and no transfer for a case variant or public credit alone.
- Overlapping names, delivery replay, import resume and repeated backfill leave each transfer consumed. The tests cover proof before import, a cleared owner, prior reassignment, deleted Entries, unpublished and archived Collections, mismatched checkpoints, a changed alias and misplaced evidence. The consumer and importer validate the same ownership evidence independently of the editable content.
- Separate PostgreSQL connections hold locks while two owners compete with a manual assignment and while a CLI import updates an Entry. The tests verify one winner, the preserved assignment and the committed revision. A forced Entry audit failure leaves no binding, owner, transfer, grant, disposition change or claim audit. Retry transfers three Entries across two Collections. Assertions compare both the durable effects and the audits to the expected Entries, bindings and revisions.
- Local HTTPS and Playwright Chromium exercise Mine, Split and ordinary Edit with View in English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. Checks cover touch, keyboard focus, Back, long terms, overflow, localized invalid FSW feedback, publication and preserved credit. Missing View hides private work. Missing fresh Edit Site Grant blocks publication. Historical linking stays off Split. `test/nexus-release.test.js` denies web, worker and activity roles access to the transfer records.
- The initial focused import, claim and release run passed 50 tests (exit 0). I closed an idle Chromium process during HTTPS teardown and then changed the cleanup order. The 25 focused claim tests passed again after review (exit 0) with normal teardown.
- `/code-review` of `5cccfbd` found two Standards improvements and no Spec issues. `ff4d7a1` shares the eligibility predicate between discovery and the locked recheck, verifies each transfer record separately from its audit, and expands the rollback and retry assertions. The final Standards and Spec reviews each reported zero outstanding findings.
- `npm run check:ticket -- 9da6c89c3dd8b8f2e106d86a3755b2c11db85e05` passed lint, typechecking, build and all 680 serial tests (exit 0). No failures, cancellations, skips or todos. `git diff --check` passed.
- Node emitted experimental SQLite and MockTimers warnings. The full run logged two `Session cleanup unavailable` messages during writer tests. All six adjacent SignMaker and SignText cases passed in isolation without those messages (exit 0).
- Tests used synthetic data and isolated services. The restricted consumer fixture requires migration 031 and the updated `db/claim-grants.sql`. Live claim delivery and automatic reconciliation remain separate tickets 34 and 35. No deployment was performed.
