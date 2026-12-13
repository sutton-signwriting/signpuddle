# 31: Use the shared Worker Lease for exports

**What to build:** Keep private downloads and public Static Exports safe when a worker stalls or a newer revision supersedes it. Preserve the manager's progress and failure information through retries.

**Blocked by:** [30: Protect web imports with a shared Worker Lease](30-protect-web-imports-with-a-worker-lease.md)

**Status:** resolved

**Spec:** [Background Worker Lease Management Refactor](../../../docs/spec.md#background-worker-lease-management-refactor)

## Acceptance Criteria

- [x] Use the shared claim, heartbeat, ownership and retry rules on `exports` for private `prepare` and public `publish`. Remove duplicate lease policy from the export worker. Use `clock_timestamp()` throughout lease and retry decisions. Preserve the table schema, reset progress and clear previous `failure` on claim.
- [x] Renew the 30-second lease with progress every 5 seconds and stop the heartbeat on exit. Guard completion, failure, requeue and worker cleanup of the claimed row by current ownership. On `LeaseLost`, leave the successor's token, progress, files and result untouched. A superseded worker cannot switch the live generation.
- [x] Keep failure classification in the export worker. Record `progress` and the applicable `failure` phase (`build` or `switch`). Retry transient failures after 5 then 10 seconds and mark the third failure `failed`. When the third lease expires unfinished, record `failed` with `failure='lease'` without a fourth execution.
- [x] Preserve private access, expiry and revision checks, public visibility checks, manual refresh and the last eligible generation. Leave Static Export publication, switching and reconciliation logic unchanged under [ADR 0008](../../../docs/adr/0008-async-exports-and-activity-telemetry.md).

## Verification notes

- [x] Extend `test/worker-lease.test.js` to exercise the common contract on synthetic `exports` rows in disposable PostgreSQL. Verify locked-row skipping, one winner after expiry, heartbeat renewal, stale-token rejection, retry timing and exhaustion. Keep the import rollback cases green.
- [x] Exercise the real worker in `test/exports.test.js` for private preparation and public publication. Supersede an in-flight claim and check the successor's row and download or live generation. Assert progress and phase on build and switch errors, lease exhaustion and recovery through manual refresh.
- [x] Keep all existing integration suites green, including `test/web-import.test.js`, `test/write-auth.test.js` and the export access, withdrawal and reconciliation cases. Use synthetic data only.

## Verification evidence

- In `test/worker-lease.test.js`, independent PostgreSQL connections skip a locked export, observe cleared failure and progress on claim, then see the heartbeat persist progress and extend the deadline. Racing after expiry yields one replacement. The old token cannot renew, complete or requeue, and the entire replacement row stays unchanged. The second failure schedules a ten-second wait and the third ends retries.
- In `test/exports.test.js`, both workers wait on an unchanged export row through expiry. The private request stays pending and the live public pointer stays unchanged until a new claim finishes. Two concurrent private attempts leave only the successor’s file for the authorized 201-entry download. A replacement token during publication stops the old worker before the storage lock and preserves the replacement row and live pointer.
- A denied dictionary read records build progress of two files and a five-second retry delay. A failed switch commit records switch progress of three files and reconciliation restores the prior manifest. Third-attempt build failure and abandoned lease exhaustion both allow manual refresh. The abandoned claim ends at three attempts with no remaining lease.
- Existing export tests check access, policy changes, expiry, superseded revisions, withdrawal and repair. The shared heartbeat tests check that renewal stops on exit and token loss.
- Review tests block private preparation while access is revoked, policy or content revision changes, or the request expires. Each checks that the job and file are gone and the download returns 404. The abandoned publication starts with progress of two and verifies the claim resets it to zero as required.

`LONG_IMPORT=1 npm run check:ticket -- 01980ed` passed typechecking and all 342 tests with no skips, including long validation, application, rollback and write authorization.
