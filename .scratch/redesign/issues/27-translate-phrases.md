# 27: Translate phrases into a passage

**What to build:** Choose dictionary matches and carry a complete translation to SignText or a new Entry.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** resolved

**User stories:** [Spec 51, 53](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 23 · Editor scope

## Acceptance criteria

- [x] Present readable dictionaries, optional alphabet fallback, longest phrase matches, ordered alternatives and links to source Entries. Retain text and choices through corrections.
- [x] Mark unresolved words. Validate sources and chosen alternatives again before handoff. Do not transfer incomplete results.
- [x] Open a complete passage in SignText or append privately with Add to the existing new Entry form. Preserve existing work and require explicit save or publication.

## Test requirements

Follow translation forms with homonyms, overlapping phrases, fallback, missing words and source or destination revocation. Compare FSW order and prove the draft and publication stay unchanged until explicit submission.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for phrase translation matching, re-validation, and safe handoff. The starting commit was `63c39436bbd2f3203b42534e5dad449cfb25ed94`.
- In `test/translate.test.js`, the first failing Chromium assertion caught a homonym resetting when the word before it was removed. Ordinary forms now check normalized longest matches, overlapping phrases, repeated words, unmapped characters, alphabet preference, spacing and exact FSW order. Identical terms expose distinct ordered signs and working source Entry links.
- HTTP submissions check missing dictionaries, incomplete text, invalid alternatives, misplaced actions, withdrawn Entries, changed signs under the same Entry ID, revoked source access and revoked Add. The tests check private responses, no disclosure of protected content, unchanged stored drafts and no publication. An excessive sign count, a 130-symbol passage and an append beyond the draft limit all allow correction.
- Chromium runs English, pt-BR with Portuguese fallback and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. It checks long labels, touch, keyboard focus, Back, localized errors, overflow, source links and left-to-right notation. SignText receives the exact passage by private POST. Append preserves the original terms, notes and passage. The stored draft stays unchanged beyond the autosave delay. Save draft persists the appended passage privately. Publish makes it visible.
- `/code-review` of `244ed6e` caught a repeated word losing its choice during phrase regrouping, indistinguishable homonyms, duplicate link logic and missing size-limit evidence. `eac607c` addressed these. I stopped the first ticket run when follow-up review found that replacing a gap with a repeated word or deleting an unmapped character could shift the selection. Both regressions failed before `4dcc6df` and now assert exact FSW through SignText. The focused translation suite passed all 36 tests (exit 0).
- A full run failed the topic-filter width assertion in `test/browse.test.js`. I stopped it between files after test 152. Delaying the stylesheet by 200 ms reproduced a width of 1293 px on a 390 px phone before CSS loaded and 390 px after load. In `3abd998` the topic test shares the existing page and font readiness check. The same delayed-stylesheet scenario passed without changing the width assertion.
- Final `/code-review` through `3abd998` found zero outstanding Standards or Spec findings. `npm run check:ticket -- 63c39436bbd2f3203b42534e5dad449cfb25ed94` passed lint, typechecking, build and all 631 serial tests with no failures, cancellations, skips or todos (exit 0). Node emitted experimental SQLite and MockTimers warnings. `git diff --check` passed.
