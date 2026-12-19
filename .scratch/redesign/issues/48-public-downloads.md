# 48: Download and refresh Static Exports

**What to build:** Find available public snapshots and let a manager check a failed build or request a refresh.

**Blocked by:** [03: Browse Cards and switch languages](03-browse-cards.md)

**Status:** resolved

**User stories:** [Spec 78–79](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 18 · Collection `37a27c8`

## Acceptance criteria

- [x] Show unavailable, current and last successful versions, CSV and JSON, revision, manifest, checksums and eligible SignMaker dictionary and alphabet feeds. Keep disabled downloads hidden.
- [x] Provide authorized manager progress, failure phase and refresh with recent authentication and applicable grants. Preserve the previous eligible generation during failure or rebuild.
- [x] Publish only a complete current generation under a live Worker Lease. Keep withdrawn or archived material inaccessible. Never expose staging storage.

## Test requirements

Use export HTTP, worker and nginx fixtures. Read the manifest and real bytes, consume a feed, fail a rebuild, refresh, then race a visibility change and verify obsolete URLs disappear.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for Static Export publication under Worker Lease, manager refresh authorization, visibility-change races and staging isolation. Starting commit `d25d20ad111ac8007a26cd35a6e3d7d49b99df5c`.
- The first failing HTTP assertion found a generic service error before the first build. `test/exports.test.js` checks the unavailable, current and last successful versions. It reads nginx bytes, checks SHA-256 against the manifest and page, round-trips CSV and JSON, and consumes SignMaker dictionary and alphabet alternatives. Migration 038 extends the public view with published file metadata. `test/admin.test.js` checks that disabled downloads stay hidden and a denied refresh changes neither the queue nor the audit log.
- Manager tests cover the exact applicable Manage Site Grant, lost access during UserInfo, step-up without replay, expiration while waiting for the queue lock and a competing refresh during a running attempt. Build, switch and lease failures retain safe feedback. The tests check the files written, refresh audit, queued revision and subsequent publication.
- A deferred commit failure initially left nginx serving a newer manifest than the one saved in PostgreSQL. The worker now rechecks the pointer and committed generation under lock. HTTP tests verify immediate restoration or withdrawal on a first build. `test/static-exports.test.js` also recreates the crash window and verifies reconciliation. Lease expiry, takeover, staged corruption and superseded revisions leave the eligible generation in place.
- Separate connections queue restriction or archive ahead of a completed staged build. Both races check the staged manifest, deny staging and generation paths, then verify all five stable nginx URLs and the anonymous Collection page return 404. `test/nexus-nginx.test.js` exercises the staging gate and separate instance roots.
- Chromium checks English, pt-BR and RTL Arabic with JavaScript off and on at 390 × 844, 768 × 1024 and 1440 × 900. It downloads a real manifest, expands checksums by keyboard and checks all four digests. It verifies focus on failure and after refresh, touch submission, progress, recovery, Back and long-name overflow.
- `/code-review` covered `26c3d2f` and `7b5cb0e`. Standards found stale settings after an authorization change, missing denial-body assertions and two duplication concerns. Spec identified the same settings race and a misleading verified-file count. Both reviewers confirmed zero outstanding findings after the fixes.
- The first ticket check passed 824 of 825 tests (exit 1). Chromium reported `ERR_TOO_MANY_RETRIES` during loopback navigation in the localized prefix search test. That case passed in isolation (exit 0) and again in the full suite without changes.
- Final `npm run check:ticket -- d25d20ad111ac8007a26cd35a6e3d7d49b99df5c` passed lint, typechecking, build and all 825 serial tests (exit 0). Zero failures, skips, cancellations or todos. Node emitted experimental SQLite and MockTimers warnings. `git diff --check` passed. All tests used isolated synthetic services and data. Deployment and live proxy checks remain outside this ticket.
