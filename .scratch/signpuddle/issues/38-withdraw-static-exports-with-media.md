# 38: Withdraw Static Exports with public media

**What to build:** Withdraw downloads alongside public media so old links cannot expose restricted or deleted content. If an attachment edit rolls back, restore only the files that readers are still allowed to see.

**Blocked by:** [36: Publish complete Static Exports atomically](36-publish-complete-static-exports.md)

**Status:** resolved

**Spec:** [Static Export Publication and Recovery Refactor](../../../docs/spec.md#static-export-publication-and-recovery-refactor)

## Acceptance Criteria

- [x] Have media publication coordinate attachment changes through the Static Export module's withdrawal, restoration and retirement operations. Keep storage primitives in `DiskMedia` / `MediaStorage`. Use the shared generation and pointer conventions without duplicating export policy in the adapter or media workflows.
- [x] Preserve Collection Write Authorization, the Collection then storage lock order and installation checks. Clear the public generation and manifest in the write transaction. Withdraw live access before committing a change and abort the change if withdrawal fails.
- [x] For public attachment replacement or removal, validate the exact pointer and retain the withdrawn generation until the transaction outcome is known. After rollback, reacquire both locks and restore only when the Collection is still public and active, the original attachment remains eligible and the saved generation still matches. Never overwrite a newer publication.
- [x] After a successful attachment change retire only the withdrawn generation. For restriction, archive or Entry deletion, irreversibly remove the live pointer and the Collection's generation directory. Keep other Collections and private downloads isolated.

## Verification notes

- [x] Extend `test/static-exports.test.js` using synthetic data, disposable PostgreSQL and a temporary `MEDIA_ROOT`. Observe live access and saved files during reversible withdrawal, then compare the restored pointer, bytes and public row after rollback. Confirm retirement after commit.
- [x] Intervene with a visibility change or successor generation before restoration and prove neither can be undone. Exercise irreversible withdrawal and check both live and retained paths are gone. Check a withdrawal failure prevents the restricted change from committing.
- [x] Keep all existing integration suites green, including the attachment, rollback and visibility workflows in `test/media.test.js`, `test/write-auth.test.js`, `test/exports.test.js` and `test/cutover.test.js`.

## Verification evidence

- In `test/static-exports.test.js`, the removal form checks that the live link disappears and the transaction clears both publication fields while the saved JSON remains readable. A forced session rollback compares the restored link, manifest, JSON bytes and full public job. A successful retry removes just that generation. A missing pointer leaves retained bytes for reconciliation, and a noncanonical pointer blocks removal.
- The same form exercises a restriction, damaged attachment, damaged generation and successful successor build between rollback and restoration. Assertions check that ineligible downloads remain offline and the successor keeps its exact link and job.
- Restriction, archive and Entry deletion check for absence of the live link and entire generation directory inside the transaction and after commit. The tests compare another Collection's download and a private job and file. An unremovable pointer returns 503 and preserves public access policy and the job.
- `test/write-auth.test.js` checks the order of authorization and withdrawal, replacement rollback after restriction, restored media bytes and committed removal. `test/media.test.js` and `test/exports.test.js` cover nginx access and installation checks. `test/cutover.test.js` checks the CLI gates.

The replacement test in `test/media.test.js` now uses a worker-published generation. It compares both live and retained CSV bytes after denied or stale changes and checks that both paths disappear after successful replacement.

Review clarified the pointer-only storage operation as `unlinkExportPointer` and shared the rollback fixture. The final `npm run check:ticket -- c59d0ee` passed typechecking and all 423 tests with no skips.
