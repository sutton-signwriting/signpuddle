# 14: Manage sessions and local access

**What to build:** Continue, confirm or end a session in Orbit and reach account tasks on the correct site.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** ready-for-agent

**User stories:** [Spec 2, 4, 39–40, 57](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 19 · In place C `7397214`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] Render signed-out, continuation, signed-in, fresh confirmation, errors and sign-out with localized forms. Link to the configured Login’s My account and Linked identities only where supported.
- [ ] Keep ordinary, silent and step-up Localized Destinations distinct, preserving eligible tool sources, filters and explicit locale. Recheck access. Background work must not extend idle time.
- [ ] Keep native max_age=900, rotated credentials, logout and Back-Channel Logout. Support the independent local adapter with local password confirmation and zero Login calls. Never fall back to it during an outage.

## Test requirements

Use Login, navigation and local HTTP tests for continuation, unsafe returns, CSRF, session expiry, logout, wrong issuer and reset or disable. Exercise both adapters and verify no automatic writes on return.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
