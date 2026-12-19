# 11: Preview and copy FSW or SWU

**What to build:** Choose an encoding for a sign or passage and copy exactly what the Notation panel displays.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** resolved

**User stories:** [Spec 28, 43](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [x] Default to FSW. Switch explicitly to SWU and back. Keep preview input private and independent for each field, including after a correction.
- [x] Return selectable text in the requested encoding with ordinary forms. Enhance with clipboard copy and truthful success or fallback feedback.
- [x] Validate the complete value and work bounds. Show localized errors and text on render failure. Neither preview nor copy changes the Entry.

## Test requirements

Round-trip a sign with sequence and a passage with lanes and punctuation. Check actual copied or selected text, mixed and trailing input rejection, inaccessible sources and unchanged revision.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. The starting commit was `de7154b14cd48023d4e69c33c833fba2bdaf47ad`.
- The first HTTP assertion in `test/browse.test.js` returned 422 for the sequence-bearing sign requested in SWU. It now returns 200 with the worked SWU text and a no-store response. The ordinary form round-trips that sign, focuses invalid input, and denies preview after access is withdrawn. Request tests reject mixed, trailing, oversized and overlong passages. `test/signwriting.test.js` covers inventory, coordinates, sequence markers and symbol limits.
- `test/notation.test.js` uses a restricted PostgreSQL role and local HTTPS. Chromium exercises English, pt-BR and RTL Arabic with scripts off and on at 390 × 844, 768 × 1024 and 1440 × 900. Assertions cover FSW defaults, a passage with both lanes and punctuation, SWU and FSW clipboard reads, keyboard selection, rejected clipboard writes, localized feedback, focus, overflow, draft recovery, clean Entry URLs and unchanged field values and revision. An oversized rendering retains the exact selectable passage alongside the Arabic image error.
- Back from the first preview returns to the Entry. Chromium can report ERR_CACHE_MISS when navigating back between private POST responses. Readers can correct the submitted text in place.
- Review of `2953ffa` found a shared request limit too small for two URL-encoded drafts and missing editor assertions. A no-script test reproduced the loss of the correction form with a full inactive draft. In `5aecede`, only the Entry preview request budget increases to 80 KiB. Tests verify correction with the other draft intact, SignText reuse of an SWU sign, and acceptance into each editor’s own FSW field. The two conversion directions share an encoding guard.
- Both Standards and Spec reviewers rechecked the cumulative diff through `5aecede` and reported no remaining findings.
- I stopped the first ticket check for review fixes. The final `npm run check:ticket -- de7154b14cd48023d4e69c33c833fba2bdaf47ad` passed lint, typechecking and all 478 tests with zero failures, cancellations or skips (exit 0).
