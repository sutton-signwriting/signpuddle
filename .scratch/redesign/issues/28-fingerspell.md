# 28: Fingerspell with a chosen alphabet

**What to build:** Use the same result and handoff controls for an alphabet-based spelling.

**Blocked by:** [27: Translate phrases into a passage](27-translate-phrases.md)

**Status:** resolved

**User stories:** [Spec 52–53](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 23 · Editor scope

## Acceptance criteria

- [x] Require a readable alphabet and show mapped characters, source links, ordered variants, preserved spaces and unmapped characters.
- [x] Allow changes to alternatives without losing input. Check selected mappings again and explain missing, removed or invalid choices.
- [x] Use the complete-result handoff from Translate for SignText or an authorized new Entry. Preserve existing draft text without saving it. Keep source and destination access checks authoritative on each request.

## Test requirements

Exercise repetitions, Unicode, gaps, reversed alternative preference, a mapping change and revoked access. Compare resulting passage and whitespace and inspect the unchanged stored draft.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for alphabet mapping re-validation, access checks, and safe handoff. The starting commit was `5499af81e0d7bb95def25ea9578171cd0a96bb38`.
- In `test/translate.test.js`, the first failing SignText assertion showed that correcting `a? a` to `aa` reset the second variant. Ordinary forms now preserve choices across word breaks and keep the second `a` when `a ab` becomes `ab`. A removed variant requires a replacement even after a length error. Removing the last mapping from a readable Collection leaves the spelling available to copy or review with another alphabet.
- HTTP tests exercise both handoffs with a missing alphabet, missing and invalid choices, edited spacing, an unmapped character, reversed preference, removed mappings and revoked access. They assert localized feedback, private responses, no disclosure of hidden content and unchanged drafts and publication. Revoking Add blocks append while spelling remains available.
- Playwright Chromium checks English, pt-BR with Portuguese fallback and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. Assertions cover touch, keyboard focus, Back, long labels, overflow, source links, decomposed accents, an unmapped emoji sequence, exact preview whitespace and canonical FSW order in SignText.
- Append preserves terms, private notes, the existing passage and competing draft choices. The stored revision and payload remain unchanged beyond the autosave delay and after Cancel. Explicit Save draft persists the appended passage without publication.
- `/code-review` of `e163fce` found a lost choice after deleting a word, a lost spelling after the last mapping disappeared, a blank replacement reset after validation, an ambiguous alert assertion and a duplicated autosave check. `ec721fc` addressed all five. The Standards and Spec reviewers found no outstanding issues on recheck.
- `npm run check:ticket -- 5499af81e0d7bb95def25ea9578171cd0a96bb38` passed lint, typechecking, build and all 640 serial tests, including all 45 tests in `test/translate.test.js` (exit 0). There were no failures, cancellations, skips or todos. Node emitted experimental SQLite and MockTimers warnings. `git diff --check` passed.
