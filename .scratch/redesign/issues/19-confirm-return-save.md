# 19: Confirm or restart a returned save

**What to build:** Start Sign in to save, return to the same Entry and decide whether to save it.

**Blocked by:** [07: Find words inline and return to results](07-inline-word-search.md), [15: Keep bookmarks for this visit](15-visit-bookmarks.md), [16: Save Entries to an account](16-account-saves.md), [18: Sign in from an Entry with a pushed request](18-entry-sign-in.md)

**Status:** resolved

**User stories:** [Spec 13–14, 33–34, 37–38](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 19 · In place C `7397214`, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [x] Push signpuddle=save:N using the Entry contract. Bind a pending action and reading state to the attempt and install it with the verified returning session. Preserve search, filters, layout, page, selection, anchor and visit bookmarks through success or cancellation. Return to the same localized search and Entry even if Login changes its own language.
- [x] Offer Save to account only as a separate protected confirmation. Bind it once to the live session, subject and accessible Entry. Sign-in, cancellation and restart save nothing. Prevent bypass through direct save controls on the pending task.
- [x] Expire the action after five minutes independently of authorization. Explain that nothing was saved and keep the reader signed in. Start again replaces the confirmation. Expired authorization itself establishes no session.

## Test requirements

Follow Login 30 with a controlled clock and real forms. Check zero saves then exactly one, double submission, wrong Entry or account, lost access, stale confirmation, both expiry orders and cancellation at either prompt.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for security-sensitive return-save confirmation and binding. The starting commit was `48a4879bf1a3ed3fe8960bc9b036e365494bccbd`.
- The first HTTP assertion failed because the Entry had no **Sign in to save** link. In `test/entry-login.test.js`, the synthetic HTTPS issuer checks the pushed request. The browser receives only the client and request URI. Callback tests verify the original language, page two of a filtered word search, selected Entry, layout and matched SignWriting position.
- Real form submissions verify zero account saves after authentication, cancellation or restart and exactly one after two simultaneous confirmations. The tests reject changes to the Entry, origin, form fields, browser session, account and task. They also check revocation, sign-out, replay and the absence of private Entry details on denial.
- Controlled clocks distinguish the five-minute action from the ten-minute authorization. A blocked insert reproduced a save that could finish after expiry. The regression test verifies rollback, a new confirmation after restart and rejection of the original form. Expired authorization leaves the stored sessions unchanged.
- Playwright Chromium uses isolated HTTPS services in English, Brazilian Portuguese and RTL Arabic with JavaScript disabled and enabled. It cancels sign-in and consent, changes the language at Login, checks the visit bookmark and follows restart, confirmation and Back. At 390 × 844, 768 × 1024 and 1440 × 900 it checks focus, readable feedback, touch targets and overflow.
- Migration 025 and the web role grants are documented in the README and deployment SQL. No live registration or deployment changed.
- The first focused run exposed a step-up clock regression and a Chromium navigation failure. The application clock check now applies to initial sign-in. Both tests passed on rerun. The first full run was stopped for review fixes, then restarted against the same base.
- Standards review fixes in `0ec3d08` and `25bea6b` centralize the save window and link validation. Tests exercise both sides of the five-minute window, a fresh five minutes after restart, authentication just before ten minutes and disagreement between application and database clocks.
- Spec review fixes cover expiry during the final session lock, visible success feedback with focus on a matched hit, and removal when another session has already saved the Entry. An expired attempt explains that an existing save is unchanged. Final `/code-review` through `25bea6b` found zero outstanding Standards findings and zero outstanding Spec findings.
- Final `npm run check:ticket -- 48a4879bf1a3ed3fe8960bc9b036e365494bccbd` passed lint, typechecking, build and all 548 serial tests, including 26 Entry sign-in tests. Zero failures, cancellations, skips or todos (exit 0). `git diff --check` passed.
