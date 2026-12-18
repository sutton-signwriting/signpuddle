# 37: Reassign a contributor’s Collection work

**What to build:** Review and transfer all work still owned by one contributor in one authorized Collection.

**Blocked by:** [36: Reassign one Entry independently](36-reassign-entry.md)

**Status:** ready-for-agent

**User stories:** [Spec 59, 64](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 06 · Entry reassignment, 08 · Restored rights, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] Select a historical or current contributor and show the Collection, distinct affected Entries, count and recipient. Exclude reassigned and removed work. Keep other Collections outside the operation.
- [ ] Bind the reviewed set and ownership versions. Require fresh authority and explicit confirmation again after a challenge. Stop for new review if the set changes.
- [ ] Apply the complete set once with auditable old and new owners using the individual transfer rule. Preserve attribution, claims and grants. Show a private completion count.

## Test requirements

Use multi-Collection fixtures and submit a changed set, revoked session, duplicate confirmation and injected rollback. Verify all-or-nothing ownership, audit, Mine and later claim behavior.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
