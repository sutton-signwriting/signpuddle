# 44: Maintain Collection details and access defaults

**What to build:** Let a manager update descriptive details and an administrator control visibility or archive safely.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** ready-for-agent

**User stories:** [Spec 9, 73–74](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 21 · Split A `1838f40`

## Acceptance criteria

- [ ] Organize settings by effective permission. Managers can update name, description, icon, kind and language. Keep existing links to exports, administration and imports by capability.
- [ ] Restrict geography, public and registered levels and archive to Admin. Validate parent region and private defaults. Review consequences and require explicit archive confirmation.
- [ ] Require recent sign-in, fresh required Site Grants and unchanged policy. Preserve safe input on error. Coordinate public withdrawal before restriction or archive and safe publication after commit.

## Test requirements

Submit manager and admin forms through HTTP, challenge and stale review. Verify directory changes, invalid combinations, denied escalation, interrupted withdrawal and actual media and export availability after restriction.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
