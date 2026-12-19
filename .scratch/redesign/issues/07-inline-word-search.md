# 07: Find words inline and return to results

**What to build:** Search a Collection by word or phrase and reopen the same results after reading a Split Entry.

**Blocked by:** [05: Switch Cards, Reader and Columns](05-switch-reading-layouts.md), [06: Organize Entries by topic and term](06-topics-and-sort.md)

**Status:** resolved

**User stories:** [Spec 10, 12, 16–17, 21, 24](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 18 · Collection `37a27c8`, 24 · Inline A `26a6da2`

## Acceptance criteria

- [x] Place Inline A mode controls above results. Keep working routes for every mode while migrating. Use shareable GET forms, literal exact, prefix and contains matching, normalized case folding and existing rank.
- [x] Compose topic, ordering, term language and the three layouts with distinct matching Entries before pagination. Keep options and selected page across layout switches, locale, Back to results and browser Back.
- [x] Preserve correctable input beside invalid or excessive search hints. For valid zero hits offer Edit search and Browse all entries. Keep navigation bounded without truncating a valid Unicode term.

## Test requirements

Compare request results to a reference scan for accents, literal wildcards and repeated terms. Follow a prefix search to page two and back in each layout. Test invalid, empty, timed-out and hidden cases separately.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. The starting commit was `b8e5236ee6d5dbcd5c4ee65c7851b534a9dd94ad`.
- The first Chromium assertion found zero Word fields on a Collection. After `ff19ca9`, `test/search.test.js` submits the inline GET form without JavaScript and compares exact, prefix and contains results with a reference scan across pages. The fixtures include decomposed accents, case folding, literal wildcard characters, repeated spellings and withdrawn Entries. Existing Symbol, Sign, Query and frequency tests exercise the other routes.
- The prefix tests check counts, topic filtering, both alphabetical directions, term language, page two, Split, browser Back and Back to results. Chromium covers Cards, Reader and Columns in English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. The tests check keyboard focus, overflow, correction and both zero-hit actions. Separate requests check invalid and excessive input, indistinguishable hidden Collections and a timeout under a held lock with successful recovery.
- `test/navigation.test.js` checks eligible and rejected search and Split options. `test/login.test.js` follows a 256-character Unicode query with a 100-character Unicode topic, language, sort, page and layout through sign-in.
- After `/code-review`, `2924146` keeps the effective alphabetical language across locale changes, shows translated terms beside matches or a missing translation notice, shares the filter forms’ search fields and adds assertions for First page and Clear topic. The regression tests include opposite English and Portuguese orders across two pages. Both reviewers reported zero remaining findings.
- `npm run check:ticket -- b8e5236ee6d5dbcd5c4ee65c7851b534a9dd94ad` passed lint, typechecking and all 465 tests with zero failures, cancellations or skips (exit 0).
