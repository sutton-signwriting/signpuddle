# 36: Reassign one Entry independently

**What to build:** Let a manager or administrator hand one historical or current Entry to another person without changing credit or permissions.

**Blocked by:** [33: Transfer still-owned Entries on a claim](33-transfer-claimed-entries.md)

**Status:** ready-for-agent

**User stories:** [Spec 58–59, 64](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 06 · Entry reassignment, 08 · Restored rights, 20 · Split Entry `3f5d433`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] Show the authorized Entry, current owner and an unambiguous same-issuer recipient. Review and confirm or cancel. Explain that the recipient still needs Collection visibility.
- [ ] Require current Manage, applicable site authority and recent sign-in. Pin owner and revision, lock and audit the transfer through Collection Write Authorization. Preserve drafts for their authors and invalidate obsolete owner edits.
- [ ] Update Mine and ordinary edit controls. Keep credit, account links, name reservations and grants unchanged. Never let import replay or a later historical claim overwrite the assignment.

## Test requirements

Exercise manager forms for unresolved historical ownership and current people. Race a stale edit or claim, change the target and revoke Manage during review. Check no transfer on cancellation or denial and correct old and new owner access.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
