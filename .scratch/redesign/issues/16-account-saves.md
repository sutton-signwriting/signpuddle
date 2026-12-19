# 16: Save Entries to an account

**What to build:** Let a signed-in reader save directly and find the same Entry on another device.

**Blocked by:** [05: Switch Cards, Reader and Columns](05-switch-reading-layouts.md)

**Status:** resolved

**User stories:** [Spec 14, 37](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 18 · Collection `37a27c8`, 19 · In place C `7397214`, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [x] Offer explicit save and remove on Split and Collection previews with account-specific feedback and a Saved list. Keep separate from visit bookmarks.
- [x] Enforce unique principal and Entry membership, origin, CSRF, live session and current read access. Handle duplicate submissions without duplicate rows or activity events.
- [x] Apply Saved before counts and paging. Exclude hidden content after revocation, archive or deletion. Keep a direct signed-in save distinct from a pending return action.

## Test requirements

Use two sessions and two issuers with the same subject. Race saves, revoke access and retry removal. Check durable membership, correct counts, no disclosure and no effect from forged or logged-out posts.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for account-scoped saved Entries schema and authorization design. The starting commit was `ac38ad01b0258a7dbc2d9ebf18dc4d23bd42a0a2`.
- The first HTTP assertion failed because a signed-in Collection had no account action. In `test/account-saves.test.js`, two sessions now race to save one Entry from Cards and Split. A third session sees one membership. A second issuer with the same subject saves and removes independently. Retries leave no duplicates or Activity Telemetry events. Sign-in alone creates no membership.
- The same suite checks forged origins, CSRF, action and path changes, swapped sessions, extra pending-action data and replay after sign-out. Held Collection locks exercise revocation, archive, deletion and session closure during removal. Assertions check the denied responses, durable membership, subsequent lists, search, previews and successful removal after access returns. Hidden saves remain private and reappear only with read access.
- The shared example in `support/roses.js` saves 13 of 15 matching Entries and checks page two, the removal control and full frequency counts through browse, word and symbol searches for both account saves and visit bookmarks. `test/local.test.js` verifies that account changes leave the original visit intact.
- Playwright Chromium exercised English, pt-BR and RTL Arabic with JavaScript off and on at 390 × 844, 768 × 1024 and 1440 × 900. Reader, Columns and Split checks cover keyboard focus, touch, localized feedback, Back, clean sharing links, empty results, expired forms and horizontal overflow.
- Review fixes in `0f7b77f` document migration 023 and the web role grants, keep Saved buttons consistent with the result set, and return a selected search or frequency hit to its current page. A regression test reproduced the 503 without writer or media grants and the 404 after changing pages, then passed with both fixes. The first full run also exposed 24 attachment test failures because the tests read the first CSRF token on the Entry. They now read the token from the form containing the revision. All 33 focused checks passed.
- Final `/code-review` from `ac38ad0` through `0f7b77f` confirmed zero outstanding Standards findings and zero outstanding Spec findings.
- Final `npm run check:ticket -- ac38ad01b0258a7dbc2d9ebf18dc4d23bd42a0a2` passed lint, typechecking and all 516 tests with zero failures, cancellations, skips or todos (exit 0). The tests used disposable PostgreSQL and synthetic services. No live deployment was performed.
