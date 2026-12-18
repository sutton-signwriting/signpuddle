# 16: Save Entries to an account

**What to build:** Let a signed-in reader save directly and find the same Entry on another device.

**Blocked by:** [05: Switch Cards, Reader and Columns](05-switch-reading-layouts.md)

**Status:** ready-for-agent

**User stories:** [Spec 14, 37](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 18 · Collection `37a27c8`, 19 · In place C `7397214`, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [ ] Offer explicit save and remove on Split and Collection previews with account-specific feedback and a Saved list. Keep separate from visit bookmarks.
- [ ] Enforce unique principal and Entry membership, origin, CSRF, live session and current read access. Handle duplicate submissions without duplicate rows or activity events.
- [ ] Apply Saved before counts and paging. Exclude hidden content after revocation, archive or deletion. Keep a direct signed-in save distinct from a pending return action.

## Test requirements

Use two sessions and two issuers with the same subject. Race saves, revoke access and retry removal. Check durable membership, correct counts, no disclosure and no effect from forged or logged-out posts.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
