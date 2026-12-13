# 36: Publish complete Static Exports atomically

**What to build:** Keep each public Collection's stable download links usable throughout a refresh. Switch readers to the complete replacement only after all Entry files and applicable SignMaker feeds have been verified.

**Blocked by:** None (can start immediately)

**Status:** resolved

**Spec:** [Static Export Publication and Recovery Refactor](../../../docs/spec.md#static-export-publication-and-recovery-refactor)

## Acceptance Criteria

- [x] Route public builds and switches through one Static Export module. Keep the leased loop, heartbeat, progress, build and switch failures, retries and private download preparation in the export worker. Preserve the shared Worker Lease and the `DiskMedia` / `MediaStorage` adapter.
- [x] Use one repeatable-read snapshot. Always produce `entries.csv` and `entries.json`, add `dictionary.json` only for dictionaries and add `alphabet.json` independently whenever the Collection has a public alphabet. Preserve the v1 manifest, revision, timestamp, file sizes and SHA-256 digests.
- [x] Centralize required-file rules, generation paths, pointer targets and the `complete()` integrity check. Reuse them in the existing verification and recovery paths. Check actual files against the saved manifest, including file types, exact inventory, sizes and hashes.
- [x] Verify staged bytes before publication. Lock the Collection before storage and preserve installation, visibility, revision and lease checks. Stale work cannot change the live generation or its successor's result.
- [x] Install the immutable generation and atomically replace `exports/live/<cid>` with a symlink to `../generations/<cid>/<generation>`. Keep staging and generation URLs inaccessible. Retain the previous generation through database commit and prune only after rechecking the live target under lock.

## Verification notes

- [x] Add `test/static-exports.test.js` using synthetic Collections, disposable PostgreSQL and a temporary `MEDIA_ROOT`. Cross dictionary and non-dictionary kinds with and without a public alphabet. Check exact output names and independently compare manifest metadata, sizes and digests to disk.
- [x] Exercise the real worker. Observe the live pointer throughout a refresh. Each lookup must see the complete old or new target without a gap. Check the committed row and unchanged live access on build failure or lost ownership.
- [x] Keep all existing integration suites green, including `test/exports.test.js`, `test/cutover.test.js`, `test/media.test.js` and `test/worker-lease.test.js`.

## Verification evidence

- The four Collection cases in `test/static-exports.test.js` compare the exact filenames and the committed and on-disk v1 manifests against independent byte counts and SHA-256 digests. They check revision, timestamp, progress and relative link target.
- The refresh test samples link targets, inventories and manifests during publication, then checks the committed revision and pruning. A blocked refresh with one altered CSV byte reproduces the original failure and now keeps the saved generation live. Separate tests check the successor's entire row after lease replacement and the queued retry after a feed build failure.
- `test/exports.test.js` checks both Entry formats, SignMaker mappings, nginx isolation, stale revisions, lease expiry, installation checks, private downloads and recovery after a deferred commit failure. `test/cutover.test.js` checks the CLI against current and damaged publications. `test/media.test.js` and `test/worker-lease.test.js` cover withdrawal and shared lease behavior.

`npm run check:ticket -- 0d4f831` passed typechecking and all 384 tests with no skips.

After review, `test/static-exports.test.js` checks withdrawal and requeue when matching database and disk manifests omit a required file or contain invalid metadata. It also checks restoration of an older dictionary while a new literature revision remains queued.

The final `npm run check:ticket -- 0d4f831` passed typechecking and all 392 tests with no skips.
