# 45: Maintain alphabet alternatives

**What to build:** Keep each character’s ordered signs usable from Collection settings through Fingerspeller.

**Blocked by:** [44: Maintain Collection details and access defaults](44-manage-collection.md)

**Status:** ready-for-agent

**User stories:** [Spec 52, 75](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage

## Acceptance criteria

- [ ] Show current characters and alternatives to authorized administrators. Add, reorder, replace and remove through accessible ordinary controls with validation feedback.
- [ ] Retain normalization and require distinct active same-Collection signs. Respect current privileged checks, recent sign-in and policy revision. Preserve order and invalidate the relevant export.
- [ ] Show changes in Fingerspeller and keep withdrawn or signless Entries out of suggestions.

## Test requirements

Use translation and admin forms to reverse preference, replace and clear a mapping. Verify spelling order, invalid foreign or deleted targets, denied change after demotion and eligible feed refresh.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
