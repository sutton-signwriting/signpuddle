# 35: Reconcile claims across retries and imports

**What to build:** Let operators recover after delivery outages and resolve historical data arriving after proof.

**Blocked by:** [34: Receive and acknowledge Login Account Claims](34-receive-account-claims.md)

**Status:** ready-for-agent

**User stories:** [Spec 59–63](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] Persist accepted bindings with no eligible data. Run restricted local reconciliation after import, resume or publication and on a repeatable catch-up path. Find newly eligible evidence only, including overlapping commits. Keep mismatches quarantined.
- [ ] Exercise Login 34’s five-second timeout, one-minute lease and fresh assertion with stable claim_id. Matching retries generate token-specific receipts without replaying effects. Never reverse a subsequent revocation or reassignment.
- [ ] Document paired readiness, one receiveClaims client, gated ingress, health then Login operator `reconcile-claims` with the exact active issuer, pending versus acknowledged and safe aggregate diagnostics. No pull feed, cross-database writes, production activation or lease changes.
- [ ] Replace obsolete proposed pull and synthetic token instructions in the existing runbook. Keep a disabled or mismatched pairing closed and report aggregate counts only. Login owns Linked identities status and delivery leases.

## Test requirements

Use HTTP, restricted CLI and worker entry points with two connections. Simulate lost and substituted receipts, restart, missing delivery, proof before and after import, duplicate reconciliation and a later qualifying name. Assert one effect per eligible record and no unintended restoration.

Use synthetic data only and isolate all test services. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
