# 45: Maintain alphabet alternatives

**What to build:** Keep each character’s ordered signs usable from Collection settings through Fingerspeller.

**Blocked by:** [44: Maintain Collection details and access defaults](44-manage-collection.md)

**Status:** resolved

**User stories:** [Spec 52, 75](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage

## Acceptance criteria

- [x] Show current characters and alternatives to authorized administrators. Add, reorder, replace and remove through accessible ordinary controls with validation feedback.
- [x] Retain normalization and require distinct active same-Collection signs. Respect current privileged checks, recent sign-in and policy revision. Preserve order and invalidate the relevant export.
- [x] Show changes in Fingerspeller and keep withdrawn or signless Entries out of suggestions.

## Test requirements

Use translation and admin forms to reverse preference, replace and clear a mapping. Verify spelling order, invalid foreign or deleted targets, denied change after demotion and eligible feed refresh.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for authorized alphabet mapping management, normalization/ordering invariants, export invalidation, and Fingerspeller consistency. Starting commit `36450b2bff0a945dc9e4e858ac4eeffab1a08a10`.
- The first failing assertion in `test/translate.test.js` found no alert after a duplicate Entry returned 422. The ordinary form now retains the character and order for correction. Move, remove and edit prepare the list for explicit saving. Tests check the chosen sign and all Fingerspeller options after reversal, replacement and clearing, including NFC and the expanded case fold of ß.
- The same suite checks a stale two-tab submission, renewed sign-in without replay, a 403 without disclosure after demotion, unchanged spelling after denial, and exclusion of deleted and signless Entries. The admin suite checks required Site Grants. Chromium covers English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on, including keyboard focus, touch, Back, translated hints, long names and overflow.
- `test/exports.test.js` submits settings forms, runs the worker, then reads the nginx feed through the SignMaker adapter. It checks no rebuild for foreign targets, repeated IDs or identical signs, previous feed availability during a rebuild, exact order, revision changes and removal of the last eligible mapping while dictionary downloads remain available.
- Both focused suites passed all 77 tests (exit 0) before review fixes. The Standards review of `cc4627b` led to a denial body assertion, shared ID validation and paired Entry IDs and signs. The Spec review caught duplicate signs after later Entry changes and unclear validation guidance. `5b2c403` preserves the first preferred Entry in settings, signed-in and anonymous Fingerspeller results, and rebuilt feeds. Six focused checks passed (exit 0).
- Follow-up review found that a browse link can include search parameters after the Entry ID. The initial ticket check was stopped between files after 16 passes. `90fbcf1` points users to the localized Share Entry link. Both Chromium checks passed again (exit 0).
- Final `/code-review` through `90fbcf1` reported zero outstanding Standards findings and zero outstanding Spec findings.
- `npm run check:ticket -- 36450b2bff0a945dc9e4e858ac4eeffab1a08a10` passed lint, typechecking, build and all 790 serial tests (exit 0). Zero failures, cancellations, skips or todos. Node emitted experimental SQLite and MockTimers warnings. `git diff --check` passed. All checks used isolated services and synthetic data.
