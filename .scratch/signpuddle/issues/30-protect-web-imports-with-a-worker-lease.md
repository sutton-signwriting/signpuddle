# 30: Protect web imports with a shared Worker Lease

**What to build:** Let an administrator review and apply one batch even when validation runs long or a worker restarts. If authorization expires late, preserve a recoverable pause without committing any Entries.

**Blocked by:** None (can start immediately)

**Status:** resolved

**Spec:** [Background Worker Lease Management Refactor](../../../docs/spec.md#background-worker-lease-management-refactor)

## Acceptance Criteria

- [x] Introduce the shared Worker Lease through the import worker. Claim only `jobs` with `kind='import'`. Atomically take the earliest available queued or expired running job with `FOR UPDATE SKIP LOCKED`. Return no work if none qualifies. Set `running`, rotate the UUID token, increment attempts, reset progress and preserve import timestamps.
- [x] Use `clock_timestamp()` for all lease and retry decisions. Give each claim 30 seconds and renew for another 30 seconds from database time every 5 seconds with current progress. Stop the heartbeat on every exit.
- [x] Guard renewal and all result writes by job ID, running state, token and deadline in the same operation. Treat `LeaseLost` as a stale attempt. Never release, finish or requeue a successor's job. Clear lease fields when the owner releases work.
- [x] During `apply`, stop the pool heartbeat once the job is locked. Renew explicitly on the transaction client at the shared interval and retain the returned `renewedUntil`. After rollback, allow only the same running token to record an error outcome before the later of the stored and returned deadlines. Never use this exception for success.
- [x] Centralize the three-attempt limit and transient retry delay of `attempts × 5 seconds`. Requeue after 5 then 10 seconds. Mark the third transient failure or an exhausted abandoned job `retryable` without a fourth execution. Preserve manual retry.
- [x] Keep `validate` → `preview`, approved `apply` → `succeeded`, `paused`, `failed`, `error_row` and `error_field` in the import worker. Preserve Collection Write Authorization, lock order, atomic Entry changes, revision, audit and receipt. Leave the schema and export worker unchanged.

## Verification notes

- [x] Start `test/worker-lease.test.js` with synthetic jobs and independent connections to disposable PostgreSQL. Hold the first eligible row locked and claim the next without waiting. Exclude future, live, unrelated and completed rows. Race two workers after expiry and observe one new token and one attempt increment.
- [x] Observe heartbeat progress and deadline extension. In a transaction opened earlier, compare the explicit renewal deadline with current database time. Confirm stale renewal and completion signal `LeaseLost` and leave the successor unchanged.
- [x] Roll back renewal and let the stored deadline pass. Verify a pause succeeds within `renewedUntil` only for the same running token. Reject it after takeover and after both deadlines expire. Verify both retry delays, no early claims and both routes to exhaustion.
- [x] Exercise the real worker in `test/web-import.test.js` and retain `test/write-auth.test.js` coverage. Include `LONG_IMPORT=1` for long validation, application and late rollback. Check that takeover yields one success and a rolled-back pause leaves no Entries, audit or revision change. Keep all existing integration suites green.

## Verification evidence

- In `test/worker-lease.test.js`, independent PostgreSQL connections hold the earliest row locked, claim the next two in order and find no eligible work among future, live, unrelated and completed rows. Racing after expiry produces one replacement token and one attempt increment.
- The heartbeat test observes progress and deadline extension, then compares explicit renewal in an older transaction with current database time. Expired and replaced claims raise `LeaseLost` on renewal and completion. The successor row stays intact and its completion clears both lease fields.
- Rollback tests reject success after stored expiry, reject a pause with both deadlines expired and allow a pause with the retained deadline. Replacing the token prevents that pause. Retry tests measure both delays, reject early claims and check both ways of reaching exhaustion.
- In `test/web-import.test.js`, an abandoned third application retains three attempts, updates the receipt timestamp, clears ownership and offers manual retry. Existing tests check manual recovery, preview, row and field errors, and a takeover with one Entry, revision increment and matching audit record. `test/write-auth.test.js` checks lock order, authorization rechecks and preservation of the successor's token, attempts and progress.
- With `LONG_IMPORT=1`, the worker tests kill the first validator, hold the replacement beyond three lease periods and verify one preview and completed import. A slow application commits all 34 Entries. Late session closure after renewal leaves a recoverable pause, the original Entry IDs, no import audit and an unchanged Collection revision.
- Review regressions in `test/worker-lease.test.js` hold a row lock through expiry and reject the waiting renewal. After an explicit stop or token loss, another heartbeat interval passes without a progress write. In `test/web-import.test.js`, replacing the token during a blocked validation stops the worker after one of three batches and rolls back the staged rows.

`LONG_IMPORT=1 npm run check:ticket -- 8fa7003` passed typechecking and all 332 tests with no skips on Node 22 and disposable PostgreSQL 17.
