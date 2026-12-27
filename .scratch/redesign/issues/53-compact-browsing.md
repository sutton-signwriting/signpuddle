# 53. Put search and Entries first

**Status:** resolved

Keep the brand, locale switcher and session links on one row. Show Collection details, search and reading layouts before the Entries, with downloads and tools below them. Keep word search as the default and explain the other modes. Give each card a compact bookmark and offer selection in Reader. Separate the zoom controls from the writing. Make saving, session actions and the way out of empty drafts easy to find.

## Verification evidence

- Started at `4b092c06504c56783d06820a78e14dda3dffdb57`. The first no-script language-switch assertion expected one closed disclosure and found zero.
- Browser coverage in `browse.test.js` and `local.test.js` checks keyboard language switching, a single header row, localized session actions and local usernames. Writer and local confirmation forms retain their existing POST behavior.
- `search.test.js` checks the default word mode, the first visible sign in both directions on mobile and desktop, Collection language, count and example text. `exports.test.js` checks that CSV and SignMaker follow the grid.
- `browse.test.js` checks Reader-only selection, both Back paths, focus restoration and zoom clearance while scrolling a wide passage. `visit.test.js` and `account-saves.test.js` exercise bookmark state, button geometry, form submissions and feedback.
- `entry-login.test.js` exercises signed-out Save, cancellation, login and account confirmation. `login.test.js` covers session summaries, hidden IDs, continuation, confirmation and account destinations. `writer.test.js` checks the empty drafts link and pointer and keyboard focus.
- Inspected Chromium renders with scripts disabled at 390 × 844 and 1440 × 900 in English and Arabic. Also checked the longer Portuguese header labels at 390 pixels.
- The first full check passed lint and typechecking and 856 of 865 tests. Eight failures involved the new disclosures, locale markup and the Word label. All eight passed in the focused rerun after corrections. The remaining JavaScript-enabled Arabic download check timed out waiting for the downloads region. All 48 export tests passed in isolation. The keyboard check now waits for the build status to receive fragment focus before using the Downloads link and verifies the destination URL.
- The four focused download and session checks passed. The final `npm run check:ticket` against the starting commit passed lint, typechecking and all 865 tests, with zero failures, cancellations or skips.
