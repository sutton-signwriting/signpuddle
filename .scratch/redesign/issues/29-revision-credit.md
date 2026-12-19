# 29: Read original credit and revision history

**What to build:** Identify who first contributed an Entry and what changed in later revisions.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** resolved

**User stories:** [Spec 26, 42, 57](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] Preserve original public credit independently of editable attribution, current owner and last editor. Show known dates, revisions, changed categories and safe editor credit in Split.
- [x] Record history with successful creation and revision, including updates through existing imports and media changes that advance revision. Keep earlier gaps explicit. Never manufacture names from private identifiers.
- [x] Apply current Entry visibility to history. Keep account keys, private evidence and internal audit records out of public output. Use a localized fallback where necessary.

## Test requirements

Publish as two different writers and update a synthetic imported Entry. Assert original credit survives, revisions appear exactly once, failed transactions leave no history and revocation hides all detail.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for original credit preservation, revision history integrity, and visibility/privacy boundaries. The starting commit was `349ad384f52cc29cc835ee8a0e65f51e5953c455`.
- The first failing HTTP assertion showed that a second writer could replace the only visible credit. In `test/writer.test.js`, two writers now publish independent attribution and public edit credit. Split shows the escaped original and each revision once, with changed categories and no account identifiers, earlier term values or audit actions. An audit failure rolls back the edit and history together. Revocation hides both the Entry and its preview. A blank first attribution still uses the localized fallback after a later edit.
- `test/browse.test.js` migrates a synthetic older installation. Only revision one retains its first attribution. The current revision and a gap remain visible where earlier details are unknown.
- `test/import.test.js` applies, updates and replays a synthetic snapshot. Split retains first credit and source dates, identifies term language, attribution and attachment changes, and hides evidence and archived history. `test/web-import.test.js` checks JSON creation, CSV updates, duplicate approvals and rollback after a changed batch. `test/media.test.js` checks attachment, replacement, removal, rejected requests, rollback and deletion.
- Playwright Chromium exercises English, pt-BR through Portuguese fallback and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. It checks preview, publication, a long byline, an unnamed edit, localized UTC dates, changed fields, gaps, keyboard focus, touch, overflow, missing Entry feedback and Back.
- `/code-review` of `bd6906d` found incorrect saved feedback after clearing credit, missing credit in autosaved draft comparisons, a whitespace-only fallback gap, a stale import prerequisite and a duplicate ordered-term query. The fixes in `7ee4098` include regression checks for preview, autosave, recovery and reconciliation. The focused review run passed all 13 tests (exit 0).
- `08deee2` corrected the remaining offline-grant prerequisite for Collection exports. Standards and Spec each reported zero outstanding findings on recheck.
- The first full check passed 647 of 648 tests. Chromium reported `ERR_NETWORK_CHANGED` on the initial loopback navigation in the no-JavaScript draft resume test. The same test passed in isolation (exit 0) without changes.
- The full rerun of `npm run check:ticket -- 349ad384f52cc29cc835ee8a0e65f51e5953c455` passed lint, typechecking, build and all 648 serial tests (exit 0). There were no failures, cancellations, skips or todos. Node emitted experimental SQLite and MockTimers warnings. `git diff --check` passed.
