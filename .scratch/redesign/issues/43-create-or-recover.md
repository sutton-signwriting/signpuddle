# 43: Create or explicitly recover a Collection

**What to build:** Create a Collection or recover administration by ID without automatic access to private material.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** resolved

**User stories:** [Spec 72](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 21 · Split A `1838f40`

## Acceptance criteria

- [x] Offer creation to the applicable global administrator or independent local operator. Validate details, icon, kind, country, region and defaults. Confirm recent authority before creating and auditing the initial Admin grant.
- [x] Provide a separate ID selection and recovery confirmation. Recheck current global authority and policy before the audited self-grant. Never expose private details before success or unarchive a Collection.
- [x] Preserve selected task across renewal and require a new confirmation. Keep the existing self-change prohibition separate from this explicit recovery.

## Test requirements

Use creation and recovery forms in both modes. Try invalid geography, regional-only authority, absent or archived targets, issuer failure, stale policy and logout during the final check. Inspect grant, audit and prior non-disclosure.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for global-admin Collection creation, explicit ID recovery, non-disclosure before success, and step-up/audit enforcement. Starting commit `bef0c91cac763097e35e666e04cd3a5b7afdda69`.
- The first failing HTTP test in `test/admin.test.js` submitted a confirmation for a different Collection at the same revision and received 303. It now receives 409. Tests check that no grant, audit or private read succeeds before confirmation. Recovery pins the actor, session authorization, Collection ID, policy and previous grant. Replaying confirmation leaves exactly one audit and one revision change. Ordinary self-changes remain forbidden.
- Creation requests check the initial Admin grant, audit, private defaults, invalid details, icon, kind, country, region and access combinations. Corrections keep safe values. Both actions reject a regional Site Grant, an unavailable issuer and logout during UserInfo. Recovery tests cover missing, archived and unpublished targets, policy and geography drift, and a prior grant changed while confirmation waits for a lock.
- OIDC and independent local tests exercise renewed sign-in, rejected old confirmations and successful resubmission. The local password tests check isolation between operators, both grant origins and both audit records. Migration 035 holds the last interrupted creation form per session. The README and runtime grants cover deployment. `test/nexus-release.test.js` checks the restricted web role and denial for other services.
- Playwright Chromium exercises creation, validation, ID correction, language switching, Back and successful recovery by a different administrator. It checks keyboard focus, touch, readable alerts, hidden details and overflow in English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900, with JavaScript off and on. All tests use isolated synthetic services and data.
- The initial admin, local, navigation and write authorization suites passed 129 tests (exit 0). The first `/code-review` of `59480ed` found lost recovery selection on access-token expiry, lost creation fields on issuer failure, unexpected parameters surviving continuation and gaps in denial and replay assertions. `0db6781` addresses these, shares form validation and strengthens the confirmation type and policy binding. All 21 focused follow-up tests passed (exit 0).
- Follow-up review found that a 503 during ID selection sent the retry to creation. I stopped the initial ticket check between files after 16 passing tests. The regression reproduced the wrong destination, and `1693544` fixed it. Three focused retry and continuation tests passed (exit 0). Final `/code-review` through `1693544` reported zero remaining Standards findings and zero remaining Spec findings.
- `npm run check:ticket -- bef0c91cac763097e35e666e04cd3a5b7afdda69` passed lint, typechecking, build and all 767 serial tests (exit 0). No failures, cancellations, skips or todos. `git diff --check` passed.
- Node emitted experimental SQLite and MockTimers warnings. The full run logged `Session cleanup unavailable` between tests 541–542 and 671–672. All four passed together on rerun (exit 0), with the cleanup message recurring in Translate. Each also passed in a separate process without the cleanup message (exit 0). Earlier tickets including 34 and 41 document the same intermittent warning. No deployment was performed.
