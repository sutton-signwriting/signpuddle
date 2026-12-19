# 26: Return a SignText passage safely

**What to build:** Edit a passage, including a nested sign, and decide which changes return.

**Blocked by:** [25: Return a SignMaker edit to its caller](25-signmaker-round-trip.md)

**Status:** resolved

**User stories:** [Spec 31, 49–50](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 23 · Editor scope

## Acceptance criteria

- [x] Restyle standalone and Entry-seeded SignText forms, writer and Entry launches, private preview and ColumnMaker handoff. Keep plain FSW correction and the current workspace.
- [x] Preserve sign reuse, nested SignMaker, lane and punctuation editing, order, insertion and removal. Cancel a nested sign independently or discard the entire passage after accepting a sign.
- [x] Validate Accept into the original field only. Handle an emptied optional passage, focus return, asset failure and lost access without publishing.

## Test requirements

Use passage and writer tests to compare exact tokens before and after both cancel levels, reorder, accept and remove. Verify print handoff, no unexpected save and private recovery after revocation.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. The starting commit was `6d36c5121c0b6b50950bf972635138eb12a6dd80`.
- The first failing Chromium assertion caught missing focus on the SignText heading. The Entry test now accepts an unchanged passage after nested Escape and compares the exact FSW. It then accepts a nested lane change, cancels SignText, and checks the original field and keyboard focus. Delayed passage validation cannot return a value during a nested edit.
- In `test/writer.test.js`, English, pt-BR and RTL Arabic run with JavaScript off and on at 390 × 844, 768 × 1024 and 1440 × 900. The checks cover blank and Entry-seeded forms, invalid FSW feedback and focus, Back, LTR notation, a long passage, visible dialog actions, exact preview and a private, uncached POST to ColumnMaker. Chromium can require resubmission when going Back to a POST. Back is tested to the original GET forms.
- Writer tests check sign reuse, insertion, punctuation changes, reordering, removal, optional clearing, draft resume and explicit publication. A failed symbol load preserves both Entry fields. Failed reuse focuses the error and editing clears it. The revocation test checks no writer POST during nested edits, a single denied autosave on passage Accept, no disclosure, retention of the unsaved FSW on screen, recovery of the earlier draft after access returns and an unchanged published revision.
- Review of `dcf533c` caught a delayed reuse response detaching the nested sign row. I stopped the interim ticket run. The regression failed on focus return before `169d905`. The fix keeps the live row, checks its lane and the exact returned tokens, and tests late success and failure after Cancel and reopen. The review fixes also cover the denied POST response, exact nested cancellation and a shared viewport assertion.
- Follow-up review caught a race between reuse and passage Accept, additions outside the scroll area and missing focus assertions after removal. In `4853899`, Chromium checks that neither action can overtake the other, newly appended punctuation is visible on a phone and removal focuses the surviving control or Insert sign. Both review axes confirmed the fixes.
- Two full runs encountered PostgreSQL deadlocks during writer fixture setup. Waiting for browser network idle in `99138db` did not prevent them. In `f1ed356` only the rolled-back fixture TRUNCATE retries, at most twice on 40P01. The final disposable database log showed the conflict with a partner session cleanup query and the reset recovered. No application request or test body retries. Final /code-review found zero outstanding Standards or Spec findings.
- Final `npm run check:ticket -- 6d36c5121c0b6b50950bf972635138eb12a6dd80` passed lint, typechecking, build and 615 serial tests with no failures, cancellations, skips or todos (exit 0). Node emitted experimental SQLite and MockTimers warnings. `git diff --check` passed.
