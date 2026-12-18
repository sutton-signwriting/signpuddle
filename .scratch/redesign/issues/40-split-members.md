# 40: Inspect one member’s Collection access

**What to build:** Select one member in Split A and see how their existing access is determined.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** ready-for-agent

**User stories:** [Spec 65–66, 68–69, 71](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 21 · Split A `1838f40`

## Acceptance criteria

- [ ] Offer a current Admin the member list beside one person’s details, or a separate detail with return on phones. Support paging, empty state and selection by exact known same-issuer account identifier. Distinguish the Global Account UUID from the internal principal key.
- [ ] Show the named Collection, explicit grant and applicable defaults. Explain private boundaries. Mark remote Site Grant details unavailable until supported. Link only to paired Login’s localized Site privileges screen. Keep local administration independent. Use the supported /{locale}/admin/grants destination on Login.
- [ ] Prevent self-grant changes on the server and make self read-only. Preserve explicit recovery separately. Restrict roster, search, selection and responses after loss of Admin. No public directory, emails or cross-issuer enumeration.

## Test requirements

Exercise admin reads and forged self-change posts, including multiple administrators. Revoke access between list and detail. Check mobile return, empty states and private denial even for a regional Site Grant.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
