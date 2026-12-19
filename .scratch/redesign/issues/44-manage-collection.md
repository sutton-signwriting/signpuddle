# 44: Maintain Collection details and access defaults

**What to build:** Let a manager update descriptive details and an administrator control visibility or archive safely.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** resolved

**User stories:** [Spec 9, 73–74](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 21 · Split A `1838f40`

## Acceptance criteria

- [x] Organize settings by effective permission. Managers can update name, description, icon, kind and language. Keep existing links to exports, administration and imports by capability.
- [x] Restrict geography, public and registered levels and archive to Admin. Validate parent region and private defaults. Review consequences and require explicit archive confirmation.
- [x] Require recent sign-in, fresh required Site Grants and unchanged policy. Preserve safe input on error. Coordinate public withdrawal before restriction or archive and safe publication after commit.

## Test requirements

Submit manager and admin forms through HTTP, challenge and stale review. Verify directory changes, invalid combinations, denied escalation, interrupted withdrawal and actual media and export availability after restriction.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for Manager/Admin settings boundaries, archive confirmation, recent sign-in/policy checks, and coordinated public media/export withdrawal. Starting commit `f72b28873e1165870aebec7c10be2db67a15ce6e`.
- The first failing HTTP assertion saw 200 for anonymous access immediately after a publication proposal. `test/admin.test.js` now requires 404 until confirmation. It checks the directory, all five Manager fields, denied escalation, invalid region and private defaults, retained input, issuer failure, stale and mismatched confirmations, renewed authority, Site Grant removal, audit records and expiry behind a Collection lock.
- `test/media.test.js` reproduced missing nginx bytes after an interrupted restriction. It now checks media and CSV before commit, immediately after rollback and after retry. The media, export and static export suites cover private reads, republication, old URLs, generation removal and session rechecks behind the storage lock.
- Playwright Chromium covers focus, correction, touch, cancellation, Back from archive review and overflow in English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. A Portuguese no-script flow publishes and archives. Navigation tests check protected returns. Migration 036 and runtime grants are covered by the release tests with isolated services and synthetic data.
- The eight focused suites passed all 254 tests (exit 0). The first `/code-review` of `231ed27` identified a misleading retry after successful public access changes, lost input during concurrent policy changes, insufficient session-isolation evidence, unexpected query parameters and duplicated role and form handling.
- `0b341e2` addressed these findings. Seven focused tests passed (exit 0). Two authorized sessions for the same account cannot share a review or interrupted form. Local password renewal invalidates the old confirmation. A missing original during publication redirects to settings with notice that public access was saved. Reconciliation then restores nginx access. Chromium cannot restore a private validation POST from browser history, so **Edit access** returns to the proposed values through a private GET and retires the old confirmation.
- Follow-up review found that an outage during correction could lose values and that the settings editor still accepted unexpected parameters. I stopped the first ticket check between files after 83 passing tests. Both new failing assertions passed after `1996bda`, along with three related checks (exit 0). The fix also reuses the existing form helpers. Follow-up `/code-review` through `1996bda` reported zero outstanding Standards findings and zero outstanding Spec findings.
- The next ticket check exposed a fixture error in test 371. The publication failure test moved the first file in a shared temporary directory, which could belong to an earlier upload. I stopped the run between files after test 402 and switched the fixture to the current attachment’s stored object key. All 33 media tests then passed together (exit 0).
- The first run to finish had 776 passes and five failures (exit 1). The Static Export fixture created OIDC sessions but omitted the synthetic issuer on the settings route. Review retrieval looked for a local session and returned 404. After adding the matching issuer, all 56 Static Export tests passed (exit 0), including restriction and archive under storage lock, complete removal and unavailable storage.
- Final `/code-review` including the fixture fixes `3daa0df` and `0d7e4f1` reported zero outstanding Standards findings and zero outstanding Spec findings.
- `npm run check:ticket -- f72b28873e1165870aebec7c10be2db67a15ce6e` passed lint, typechecking, build and all 781 serial tests (exit 0). Zero failures, cancellations, skips or todos. `git diff --check` passed.
- Node emitted experimental SQLite and MockTimers warnings. The full run logged `Session cleanup unavailable` between passing Translate tests 555 and 556. Both passed in separate processes without that message (exit 0). Earlier ticket 43 records the same warning. No deployment or external changes were made.
