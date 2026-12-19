# 35: Reconcile claims across retries and imports

**What to build:** Let operators recover after delivery outages and resolve historical data arriving after proof.

**Blocked by:** [34: Receive and acknowledge Login Account Claims](34-receive-account-claims.md)

**Status:** resolved

**User stories:** [Spec 59–63](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] Persist accepted bindings with no eligible data. Run restricted local reconciliation after import, resume or publication and on a repeatable catch-up path. Find newly eligible evidence only, including overlapping commits. Keep mismatches quarantined.
- [x] Exercise Login 34’s five-second timeout, one-minute lease and fresh assertion with stable claim_id. Matching retries generate token-specific receipts without replaying effects. Never reverse a subsequent revocation or reassignment.
- [x] Document paired readiness, one receiveClaims client, gated ingress, health then Login operator `reconcile-claims` with the exact active issuer, pending versus acknowledged and safe aggregate diagnostics. No pull feed, cross-database writes, production activation or lease changes.
- [x] Replace obsolete proposed pull and synthetic token instructions in the existing runbook. Keep a disabled or mismatched pairing closed and report aggregate counts only. Login owns Linked identities status and delivery leases.

## Test requirements

Use HTTP, restricted CLI and worker entry points with two connections. Simulate lost and substituted receipts, restart, missing delivery, proof before and after import, duplicate reconciliation and a later qualifying name. Assert one effect per eligible record and no unintended restoration.

Use synthetic data only and isolate all test services. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for cross-service claim retry/reconciliation, overlapping commit safety, and runbook/pairing invariants. Starting commit `7f6ddf7e29d4ef9a5d8f1246e43f8b0d57a5ece7`.
- The first restricted CLI check failed because the command was missing. The startup test then observed level 0 instead of Edit. In a separate race, a deferred binding committed after the publication scan and left access at 0. The claims service now scans on startup, on committed import and binding notifications, and every minute. The importer receives no new privileges.
- `test/legacy-claims.test.js` exercises the restricted CLI and worker against disposable PostgreSQL. An unpublished partial import stays inactive until resume. Concurrent passes report one grant, one transfer and one audit for each effect. A lost database connection misses an import, the minute sweep recovers it, and another publication verifies that notifications resumed. Missing Entry checkpoints stay excluded and a mismatched grant enters review once. Unpaired, local, mixed and unauthorized runs produce no effects or private diagnostics.
- The synthetic Login fixture sends independently signed HTTPS assertions and checks each receipt with Web Crypto. Local reconciliation cannot supply a missing delivery. Withholding a committed response causes a real five-second timeout. A controlled clock advances through one-minute leases, an expired proof fails after receiver restart, a substituted receipt leaves delivery pending and a fresh token for the same claim ID succeeds. Later revocation and reassignment stand through retries and reconciliation. Only a distinct qualifying name restores the highest historical grant.
- `test/nexus.test.js` checks the launcher command, dedicated account, database and apex rejection. The nginx and release tests cover closed ingress, paired staging, browser protection, role separation and pre-activation registration. The runbook distinguishes local recovery from Login’s pairing, health check and operator command. Login 34 was consulted read-only. All test data and services were synthetic and isolated. Live paired rehearsal and production activation remain separate deployment steps.
- All 56 initial focused tests passed (exit 0). `/code-review` of `ef03249` identified coverage gaps, a duplicated eligibility rule and a lock timeout that could leave PostgreSQL working after the client gave up. A held-lock test reproduced the blocked connection. `636da35` moves the claims service timeout to PostgreSQL, keeps a healthy listener through scan failures, shares the active Collection check and strengthens recovery, launcher and receipt tests. Six focused review checks passed (exit 0). Both reviewers rechecked the cumulative diff and reported zero outstanding Standards or Spec findings.
- `npm run check:ticket -- 7f6ddf7e29d4ef9a5d8f1246e43f8b0d57a5ece7` passed lint, typechecking, build and all 695 serial tests on `636da35` with exit 0. No failures, cancellations, skips or todos. Node emitted experimental SQLite and MockTimers warnings. `deploy/verify-units` and `git diff --check` passed.
