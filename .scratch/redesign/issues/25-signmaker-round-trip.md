# 25: Return a SignMaker edit to its caller

**What to build:** Open SignMaker from a supported sign field without losing the surrounding task.

**Blocked by:** [09: Build and match a sign inline](09-inline-sign-search.md), [22: Write, preview and publish an Entry](22-write-and-publish.md)

**Status:** resolved

**User stories:** [Spec 19, 28, 49](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 23 · Editor scope, 24 · Inline A `26a6da2`

## Acceptance criteria

- [x] Style the standalone blank and Entry-seeded form, feed selection, preview, search and Customize handoffs. Keep plain FSW available on load or feed failure.
- [x] Cover writer, Entry preview and Inline Sign search. Preserve the existing workspace including palette, board, coordinate, variant, sequence, lane and independent search behavior.
- [x] Accept validates into the invoking field and triggers normal input handling. Cancel retains the exact previous value. Restore focus and keep unrelated fields and submission private.

## Test requirements

Exercise writer, search and tool forms, inaccessible dictionary or alphabet feeds, invalid input and canceled or accepted edits. Check narrow-screen access to dialog controls and no publication or accidental form submit.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. The starting commit was `285a6d075033d1fe7535bbf9a57230b97ba08f0a`.
- The first no-JavaScript Chromium assertion failed because invalid SignMaker input did not receive focus. The writer suite now checks correction, focused feedback, removal of outdated preview actions, a failed workspace load and accepted edits triggering normal input handling.
- Chromium exercises English, Brazilian Portuguese and RTL Arabic with JavaScript off and on at 390 × 844, 768 × 1024 and 1440 × 900. It checks the Entry seed, LTR notation, dialog controls within the viewport, keyboard focus return, exact edited preview, Back to the form and the private POST to Customize. Back from Customize to a POST preview can require resubmission in Chromium. The existing same-tab handoff and private cache policy are unchanged.
- Entry preview tests preserve the original SWU and encoding on Escape, reject an overflowing coordinate and return only the corrected sign. The unrelated passage and published Entry stay unchanged. Writer and search tests cover palette drag, board, variants, sequence, lanes, separate search, draft recovery and explicit submission with retained matching options.
- The exports browser test loads a real synthetic dictionary and verifies disabled choices for initial, empty and revoked feeds. After archive, dictionary and alphabet failures retain typed FSW and the server denies preview.
- Review of `7a2a96f` found stale validation feedback, incomplete feed assertions, repeated error handling and a blank alert style. The first ticket run stopped after the bookmark assertion caught a newline before the Entry seed. In `9510894` the focused bookmark, feed, feedback and delayed validation checks passed. Both successful and rejected validation responses ignore later corrections to notation or encoding.
- Follow-up review found that delayed Accept responses could interrupt a coordinate correction. After stopping the interim checks, I fixed committed changes in `44aa55f` and in-progress typing in `55148a7`. The test releases both a success and a rejection before blur, verifies focus and the unchanged caller, then accepts the corrected sign. Final `/code-review` found zero outstanding Standards or Spec findings.
- Final `npm run check:ticket -- 285a6d075033d1fe7535bbf9a57230b97ba08f0a` passed lint, typechecking, build and all 606 serial tests with no failures, cancellations, skips or todos (exit 0). Node emitted experimental SQLite and MockTimers warnings. `git diff --check` passed.
