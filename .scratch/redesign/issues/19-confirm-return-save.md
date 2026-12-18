# 19: Confirm or restart a returned save

**What to build:** Start Sign in to save, return to the same Entry and decide whether to save it.

**Blocked by:** [07: Find words inline and return to results](07-inline-word-search.md), [15: Keep bookmarks for this visit](15-visit-bookmarks.md), [16: Save Entries to an account](16-account-saves.md), [18: Sign in from an Entry with a pushed request](18-entry-sign-in.md)

**Status:** ready-for-agent

**User stories:** [Spec 13–14, 33–34, 37–38](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 19 · In place C `7397214`, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [ ] Push signpuddle=save:N using the Entry contract. Bind a pending action and reading state to the attempt and install it with the verified returning session. Preserve search, filters, layout, page, selection, anchor and visit bookmarks through success or cancellation. Return to the same localized search and Entry even if Login changes its own language.
- [ ] Offer Save to account only as a separate protected confirmation. Bind it once to the live session, subject and accessible Entry. Sign-in, cancellation and restart save nothing. Prevent bypass through direct save controls on the pending task.
- [ ] Expire the action after five minutes independently of authorization. Explain that nothing was saved and keep the reader signed in. Start again replaces the confirmation. Expired authorization itself establishes no session.

## Test requirements

Follow Login 30 with a controlled clock and real forms. Check zero saves then exactly one, double submission, wrong Entry or account, lost access, stale confirmation, both expiry orders and cancellation at either prompt.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
