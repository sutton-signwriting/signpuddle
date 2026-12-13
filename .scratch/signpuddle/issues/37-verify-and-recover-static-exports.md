# 37: Verify Static Exports at cutover and recover committed generations

**What to build:** Let operators inspect a frozen installation without changing the evidence. Give them a separate reconciliation operation that restores intact downloads, queues replacements for damaged publications and removes ineligible files.

**Blocked by:** [36: Publish complete Static Exports atomically](36-publish-complete-static-exports.md)

**Status:** resolved

**Spec:** [Static Export Publication and Recovery Refactor](../../../docs/spec.md#static-export-publication-and-recovery-refactor)

## Acceptance Criteria

- [x] Move both operations behind the Static Export module. Route `signpuddle-import --cutover` through `verifyPublication` and the media reconciliation command through `reconcileExports`. Share integrity and pointer rules while keeping all repairs out of verification.
- [x] Preserve `expected`, `verified`, `unexpected` and the CLI exit behavior. Require a succeeded public job at the current revision, matching v1 manifest and Collection, exact applicable files, correct relative symlink and intact bytes. Report unexpected live names. Never initialize storage, write rows or files, switch links, withdraw, prune or requeue during verification.
- [x] Reconcile database and disk inventory with installation checks and Collection then storage locks. Restore a complete saved generation after a lost pointer or failed switch commit. Discard uncommitted generations without cancelling a newer queued revision. A restored older revision still fails cutover.
- [x] Withdraw a damaged saved generation, clear its public generation and manifest and reset the public job for rebuild. Withdraw missing or hidden Collections' files without queuing public work. Propagate storage and permission errors without treating them as corruption. Preserve existing abandoned-file cleanup and private expiry.

## Verification notes

- [x] Extend `test/static-exports.test.js` with synthetic data, disposable PostgreSQL and a temporary `MEDIA_ROOT`. For a missing link, incorrect target, missing or extra file, manifest mismatch, same-size corruption and unexpected hidden publication, compare the report with the expected counts. Prove rows, queue state, file bytes, names and symlink targets remain unchanged after verification.
- [x] Reconcile the same recoverable, damaged and hidden cases. Check the restored target, withdrawn paths, queued rebuild and absence of hidden work as applicable. Verify a completed rebuild passes cutover.
- [x] Force a deferred commit failure after the pointer switches. Check the previous files survive, verification leaves the discrepancy intact and reconciliation restores the committed manifest while preserving the pending refresh.
- [x] Keep all existing integration suites green, including the worker and nginx cases in `test/exports.test.js`, real CLI in `test/cutover.test.js` and `test/media.test.js`.

## Verification evidence

- In `test/static-exports.test.js`, verification runs in a read-only transaction against synthetic publications. Each discrepancy check compares report counts, every export row, directory names, link targets and file bytes before and after. An empty installation stays empty.
- Missing and absolute links recover the exact relative target without changing the job. The deferred trigger test observes revision 2 on disk after commit failure, compares revision 1 bytes, then checks restoration, orphan removal, an unchanged queued refresh and a failing cutover for the older revision.
- Missing, extra, altered and mismatched files, missing saved metadata and a stale damaged job exercise withdrawal, cleared metadata, reset attempts and progress, then a successful rebuild. Matching invalid manifests also fail verification and trigger withdrawal.
- Private, unpublished, archived and missing Collections count as unexpected and lose both paths without public work. Permission and parent path errors preserve the evidence. Cleanup removes expired private downloads and abandoned staging data while retaining fresh files.
- `test/cutover.test.js` exercises CLI exit codes and counts. `test/exports.test.js` covers worker and nginx delivery, installation checks and failed commits. `test/media.test.js` exercises media reconciliation and withdrawal.

`npm run check:ticket -- a9df861` passed typechecking and all 409 tests with no skips. Verification used disposable infrastructure only. Live cutover remains an operator task.

Review added cases for a missing public job, a succeeded job with both publication fields cleared, and an uppercase alias alongside the canonical live link. The first two cases must rebuild and pass verification. The alias must disappear without invalidating the committed publication.

The final `npm run check:ticket -- a9df861` passed typechecking and all 412 tests with no skips.
