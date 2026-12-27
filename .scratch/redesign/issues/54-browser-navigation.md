# 54. Wait for browser navigation before reading or reloading a page

**Status:** resolved

GitHub Actions run 52041554811 failed when the no-script symbol search reloaded before the GET had finished loading. Verify the same browser boundary throughout the suite, including keyboard and touch submission, Back and redirects to the current URL.

## Verification evidence

Started at `ef823bdd59dcdfd34b0320127b8cbcae008264ae`. A temporary Chromium probe held the symbol results stylesheet until DOMContentLoaded. The assertion that load had fired before reload failed with `false !== true` on the original click and passed with the shared navigation helper.

The helper finishes the current document before listening for the next main-frame load and triggering the action. This covers redirects to the same URL and excludes the Reader's history updates. Fragment links wait for their target URL. The first focused search run exposed a fragment-only second Reader click, which now waits for `#preview`.

## Browser coverage

- `search` checks word, symbol and sign reloads, sign counts, query correction, empty results, filters, frequency, pagination, localized layouts, Reader focus and both Back paths.
- `browse`, `account-saves` and `visit` check localized directories, preview and tool links, result selection, language, term and topic filters, Saved membership, removal and expired sessions.
- `admin`, `legacy-claims` and `media` check Collection changes, correction and member focus, claimed Entry edits, attachment feedback and removal after reload.
- `entry-login`, `login` and `local` check same-tab and popup returns, consent and recovery, session changes, saved reading positions and private imports.
- `translate` and `writer` check choices, tool handoffs, draft saves, publication, conflicts, deletion, reassignment, language changes and restored fields after Back or reload.
- `notation` and `print` check conversion, validation, copied text, preview images and print pages.
- `exports`, `web-import`, `nexus-release` and its shared `deploy/smoke.mjs` flow check receipts, status changes, approval, recovery and persisted data.
- `bookmarks` already waits for its locale destination. Downloads, in-page controls, required-field validation and deliberately paused requests retain their own synchronization.

## Test runs

All 31 search tests passed after the Reader adjustment. Ten isolated runs of the word, symbol and sign reload tests passed all 30 checks with no skips. The first 15 affected files passed 488 tests. Entry login passed all 45. Two Writer cases waited for a load while a required radio group was still empty. Keeping the original focus assertion for validation and waiting on the completed submission passed both localized reconciliation cases with scripts off and on.

The isolated Writer rerun passed all 120 tests. The subsequent serial run of all 17 affected test files passed 653 of 653. The final `npm run check:ticket` against the starting commit passed lint, typechecking and all 865 tests in `npm test`. Both runs had zero failures, cancellations or skips.
