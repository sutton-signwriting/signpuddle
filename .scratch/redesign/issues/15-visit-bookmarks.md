# 15: Keep bookmarks for this visit

**What to build:** Let a visitor mark an Entry, find it under Saved and remove it during this visit.

**Blocked by:** [05: Switch Cards, Reader and Columns](05-switch-reading-layouts.md)

**Status:** ready-for-agent

**User stories:** [Spec 13, 34](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 18 · Collection `37a27c8`, 19 · In place C `7397214`, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [ ] Expose visit-only bookmark and removal from the Collection and Split Entry. Bind a bounded set to an opaque session cookie with ordinary protected forms.
- [ ] Apply Saved before counts and paging. Preserve current browsing choices and offer an empty state. Recheck visibility on each request.
- [ ] Keep visit state across cancellation and separate from any account. Do not expose private identifiers in cookies, public caches or shared links.

## Test requirements

Use two browser contexts and HTTP requests to verify duplicate adds, removal, expiry, forged submissions, canceled sign-in and disappearance after withdrawal.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
