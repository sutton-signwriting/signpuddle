# 43: Create or explicitly recover a Collection

**What to build:** Create a Collection or recover administration by ID without automatic access to private material.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** ready-for-agent

**User stories:** [Spec 72](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 21 · Split A `1838f40`

## Acceptance criteria

- [ ] Offer creation to the applicable global administrator or independent local operator. Validate details, icon, kind, country, region and defaults. Confirm recent authority before creating and auditing the initial Admin grant.
- [ ] Provide a separate ID selection and recovery confirmation. Recheck current global authority and policy before the audited self-grant. Never expose private details before success or unarchive a Collection.
- [ ] Preserve selected task across renewal and require a new confirmation. Keep the existing self-change prohibition separate from this explicit recovery.

## Test requirements

Use creation and recovery forms in both modes. Try invalid geography, regional-only authority, absent or archived targets, issuer failure, stale policy and logout during the final check. Inspect grant, audit and prior non-disclosure.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
