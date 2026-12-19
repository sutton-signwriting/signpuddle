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

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for Manager/Admin settings boundaries, archive confirmation, recent sign-in/policy checks, and coordinated public media/export withdrawal. Starting commit `f72b28873e1165870aebec7c10be2db67a15ce6e`.
- The first failing HTTP assertion saw 200 for anonymous access immediately after a publication proposal. `test/admin.test.js` now requires 404 until confirmation. It checks the directory, all five Manager fields, denied escalation, invalid region and private defaults, retained input, issuer failure, stale and mismatched confirmations, renewed authority, Site Grant removal, audit records and expiry behind a Collection lock.
- `test/media.test.js` reproduced missing nginx bytes after an interrupted restriction. It now checks media and CSV before commit, immediately after rollback and after retry. The media, export and static export suites cover private reads, republication, old URLs, generation removal and session rechecks behind the storage lock.
- Playwright Chromium covers focus, correction, touch, cancellation, Back from archive review and overflow in English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. A Portuguese no-script flow publishes and archives. Navigation tests check protected returns. Migration 036 and runtime grants are covered by the release tests with isolated services and synthetic data.
