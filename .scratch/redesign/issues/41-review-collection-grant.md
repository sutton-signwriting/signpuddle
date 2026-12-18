# 41: Review and confirm one Collection Grant

**What to build:** Add a known person, change their level or revoke a Collection Grant after comparing effective access.

**Blocked by:** [30: Edit owned Entries with View and find Mine](30-owner-edit-and-mine.md), [40: Inspect one member’s Collection access](40-split-members.md)

**Status:** ready-for-agent

**User stories:** [Spec 65, 67–71](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 21 · Split A `1838f40`

## Acceptance criteria

- [ ] Offer Add person for known same-issuer accounts, View, Add, Edit, Manage, Admin and revoke. Review the named person, Collection, before and after levels, public or registered defaults, owner editing and loss of private access. Cancel without changes.
- [ ] Bind review to actor, target, policy revision and proposal. Require fresh authorized confirmation through Collection Write Authorization. Block direct unreviewed posts, self-changes and removal of the last enabled administrator. Allow another administrator to act after appointment. Bind step-up to the same administrator with max_age=900 and retain review state privately on SignPuddle.
- [ ] After step-up require confirmation again. On drift show current access for new review. On authority loss hide membership. Audit only the confirmed grant, leaving Site Grants, ownership and other Collections unchanged.

## Test requirements

Use two administrators, held locks and two Collections. Test grant, change, revoke, duplicate, tampered and stale proposals, step-up, last administrator and demotion. Inspect private denial and retained public owner edits after revocation.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
