# 13: Preview and print passage columns

**What to build:** Adjust a passage for print and inspect its pages before printing.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** resolved

**User stories:** [Spec 31, 50](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 23 · Editor scope

## Acceptance criteria

- [x] Use Orbit controls for bounded width, height and spacing from standalone FSW, a read-only Entry or a private SignText preview. Keep width 64–640, height 64–880 and spacing 0–64.
- [x] Preserve the existing pagination algorithm, lane shifts, punctuation bounds, order down then right, scaling warnings and page breaks. Exclude controls from print.
- [x] Return localized corrections, preserve input, recheck source access and leave Entry and draft unchanged.

## Test requirements

Use the print suite’s multi-page worked example and compare positions, overflow and page count in preview and print. Include an invalid dimension, narrow page, RTL and revoked source.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The session log reports Codex model `gpt-6.3-astra`. The starting commit was `c97d06b27ee00e4ddfa7a422704cbaabb20f43da`.
- The first failing HTTP test in `test/print.test.js` found that width 641 reset to 200. The correction test checks the passage, dimensions, spacing and selected print action. Boundary tests cover invalid and fractional values.
- The worked example compares Arabic preview SVGs with the two printed pages and checks lane positions, punctuation, order and dimensions. A narrow page checks the scale and warning in both views. Chromium counts the actual PDF pages from both Entry views.
- Local HTTPS Chromium checks cover English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with scripts off and on. They exercise touch, keyboard focus, corrections, Back to the initial form, numbered pages, overflow, print-only styling and returning to preview. Browser history can require resubmission between private POST responses, so Print view offers a Preview button that resubmits the settings without putting FSW in a URL.
- With disposable PostgreSQL and restricted roles, `test/translate.test.js` verifies private SignText handoff, unchanged saved draft and Entry revisions, and no content disclosure after revoking preview and print access.
- Visual inspection covered the stacked phone and tablet layouts and side-by-side desktop preview. The Orbit mark, sky and Manrope files match the approved prototype at `13509bc`.
- Review exposed rounding before validation, duplicated PDF counting and an incomplete Back check. The fixes preserve submitted numeric text, reject rounded fractions and underflow, test equivalent whole pixels, and verify that Back removes the preview and warning. After an intermittent page-count failure, PDF checks now wait for the second preview sheet and decoded images. Four consecutive focused runs passed.
- Standards and Spec reviewers found no remaining issues through `33c8790`. The final `npm run check:ticket -- c97d06b27ee00e4ddfa7a422704cbaabb20f43da` passed lint, typechecking and all 487 tests with zero failures, cancellations or skips (exit 0).
