# 15: Keep bookmarks for this visit

**What to build:** Let a visitor mark an Entry, find it under Saved and remove it during this visit.

**Blocked by:** [05: Switch Cards, Reader and Columns](05-switch-reading-layouts.md)

**Status:** resolved

**User stories:** [Spec 13, 34](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 18 · Collection `37a27c8`, 19 · In place C `7397214`, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [x] Expose visit-only bookmark and removal from the Collection and Split Entry. Bind a bounded set to an opaque session cookie with ordinary protected forms.
- [x] Apply Saved before counts and paging. Preserve current browsing choices and offer an empty state. Recheck visibility on each request.
- [x] Keep visit state across cancellation and separate from any account. Do not expose private identifiers in cookies, public caches or shared links.

## Test requirements

Use two browser contexts and HTTP requests to verify duplicate adds, removal, expiry, forged submissions, canceled sign-in and disappearance after withdrawal.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for visit bookmark state and security design. The starting commit was `514e16d829cf2702de700fdac9467c4c0eedf69e`.
- The first HTTP test found that an empty Saved list still showed all Entries. In `test/visit.test.js`, two isolated browsers and ordinary form requests now check an empty list, concurrent duplicate adds, removal, expiry, forged requests, the opaque session cookie, private no-store responses and clean Share Entry links. The chosen limits are 100 Entries and 24 hours. Two simultaneous additions compete for the last slot without evicting earlier choices.
- The same suite saves 13 of 15 matching Entries and checks the second page of browse, word and symbol results and the full frequency counts. It verifies deletion, loss of public access and archive through fresh reads, previews and rejected forms. It also checks that cancellation returns once to the same Split Entry, rejects a changed session and leaves bookmarks separate from the account.
- Chromium used synthetic HTTPS services and disposable PostgreSQL. English, Brazilian Portuguese and RTL Arabic ran with JavaScript off and on at 390 × 844, 768 × 1024 and 1440 × 900. Assertions cover touch, keyboard focus, Back, language direction, layout, removal feedback, empty results and expired forms. The initial full run saw a transient phone overflow returning from Split. The focused rerun and all 32 browse tests passed. Bookmark buttons now wrap within their cards and the layout assertion waits for fonts.
- Review fixes in `7cc3446` keep a phone preview open, restore empty-search recovery links, and return localized errors for oversized forms and service outages. `test/local.test.js`, `test/login.test.js` and `test/visit.test.js` cover sign-in, cookie separation and the selected Entry. `test/nexus-release.test.js` confirms that a restored database has no visit handles. Nine focused checks passed.
- In `90b0fd8`, `test/navigation.test.js` and `test/visit.test.js` verify both Back links when signing in from a second frequency hit. Successful sign-in opens the selected Entry without carrying a different visit-only selection into the account. Cancellation retains the visit context. All four focused checks passed.
- Final `/code-review` through `90b0fd8` confirmed zero outstanding Standards findings and zero outstanding Spec findings.
- Final `npm run check:ticket -- 514e16d829cf2702de700fdac9467c4c0eedf69e` passed lint, typechecking and all 510 tests with zero failures, cancellations, skips or todos (exit 0). No live services or deployments were involved.
