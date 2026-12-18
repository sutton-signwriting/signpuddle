# 32: Restore each Collection’s highest historical grant

**What to build:** Make a new verified name restore the right Collection access through the existing isolated consumer before exposing a live endpoint.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**User stories:** [Spec 60–63](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 21 · Split A `1838f40`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] For a distinct claim, consider only Collections for which this exact new name has eligible historical grants. Rank all verified names of this issuer and subject there, including previously bound levels through Manage and Admin.
- [ ] Replace the old local-override and revocation veto. Restore automatically after revocation or downgrade, preserve a higher current grant and leave unrelated Collections and Site Grants alone. Retain checkpoint mismatch protection.
- [ ] Serialize competing claims and administrator changes. Commit grant, disposition, policy revision, matching checkpoint and audit together. A matching repeat or ordinary backfill cannot reapply a consumed effect.

## Test requirements

Use the restricted legacy claim and import fixtures. Try Edit then Admin and the reverse, revoke Admin then claim a qualifying lower name, claim an unrelated name and replay the original. Check actual access, audit count, drift and rollback.

Use synthetic data only and isolate all test services. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
