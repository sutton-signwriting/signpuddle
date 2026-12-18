# 48: Download and refresh Static Exports

**What to build:** Find available public snapshots and let a manager check a failed build or request a refresh.

**Blocked by:** [03: Browse Cards and switch languages](03-browse-cards.md)

**Status:** ready-for-agent

**User stories:** [Spec 78–79](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 18 · Collection `37a27c8`

## Acceptance criteria

- [ ] Show unavailable, current and last successful versions, CSV and JSON, revision, manifest, checksums and eligible SignMaker dictionary and alphabet feeds. Keep disabled downloads hidden.
- [ ] Provide authorized manager progress, failure phase and refresh with recent authentication and applicable grants. Preserve the previous eligible generation during failure or rebuild.
- [ ] Publish only a complete current generation under a live Worker Lease. Keep withdrawn or archived material inaccessible. Never expose staging storage.

## Test requirements

Use export HTTP, worker and nginx fixtures. Read the manifest and real bytes, consume a feed, fail a rebuild, refresh, then race a visibility change and verify obsolete URLs disappear.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
