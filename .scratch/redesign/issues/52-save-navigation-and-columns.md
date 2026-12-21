# 52: Finish draft saves before reload and keep Saved in place in Columns

**Status:** resolved

Follow up on GitHub Actions run 50714909628. A writer must be able to reload the saved Fingerspeller choices without publishing. A visitor must be able to tap Saved after bookmarking a search result while its passage loads.

## Verification evidence

- Starting commit `27c3b5da7ccb8bfc98f606691468ef5e4b7ecf85`. Both reported scenarios passed on the first focused run.
- In 30 runs of the no-JavaScript Fingerspeller scenario on two CPUs, three reloads failed with `Not attached to an active page`. The POST returned 303 and the redirected GET returned 200. The click returned after commit but before DOMContentLoaded. The preceding editor could still emit its own load event during the click.
- The Arabic Columns run reproduced the four-second URL timeout without a request for Saved. Holding the passage SVG at 1440 × 900 moved the link from y=238 to y=−182 on release. A tap at the original coordinates hit the results list.
- The draft save helper waits for the main frame navigation and load, then asserts “Draft saved” at all five save sites in `test/translate.test.js`. The 30-run reproduction passed with the helper. The original reload still checks the exact appended signs, and the unpublished Entry assertion remains in place.
- The new Chromium test in `test/visit.test.js` held the SVG across focus and measured the link before and after decode. The original template failed with `−182.015625 !== 237.984375`. Giving Columns the same passage height as the SVG renderer kept the link in place. The touch probe then reached the expected localized Saved URL.
- Three consecutive runs of `node --test test/translate.test.js test/visit.test.js` each passed all 68 tests with no skips or cancellations.
- `npm run check:ticket -- 27c3b5da7ccb8bfc98f606691468ef5e4b7ecf85` passed lint, TypeScript and all 861 tests in `npm test` with zero failures, cancellations or skips.
