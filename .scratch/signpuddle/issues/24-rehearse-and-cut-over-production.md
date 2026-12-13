# 24: Rehearse cutover and promote verified redirects

**Goal:** Move signpuddle.org to the Nexus production service with a reversible burn-in and explicit evidence before permanent redirects.

**Blocked by:** [08: Run an independent installation with local accounts](08-run-with-local-accounts.md), [12: Explore frequency and drill down to matching Entries](12-explore-symbol-frequency.md), [15: Lay out columns and customize SVG and PNG](15-print-and-customize-signwriting.md), [18: Bind verified legacy claims to Collection Grants](18-bind-verified-legacy-grants.md), [21: Resolve bookmarks across all five legacy prefixes](21-redirect-legacy-bookmarks.md), [23: Deploy and smoke-test isolated Nexus staging](23-smoke-test-nexus-staging.md)

**Status:** ready-for-human

**Model tier recommendation:** astra-high

**Spec:** [Verification and cutover](../../../docs/spec.md#verification-and-cutover)

## Acceptance Criteria

- [ ] Record staging proof of legacy password, email and review claims through binding, bookmark parity across all five prefixes, public and private CSV/JSON cycles and SignMaker consumption. Resolve any missing handoff before cutover.
- [ ] Verify `svc-signpuddle`, its own database and storage, production Login registration and credentials, backups, consumer migration and an independent legacy job rollback path.
- [x] Rehearse write freeze, final delta import, reconciliation, publication, smoke and rollback. Account for writes accepted after promotion. Document stop conditions and operator decisions.
- [ ] Begin the authorized switch with 302 only. Monitor misses, access, exports and jobs through burn-in. Require recorded approval before 301, keep canonical targets live and retire superseded nightly jobs after replacement verification.

## Verification notes

Run a synthetic rollback drill including a failed gate and interrupted legacy fetch. Record reconciled counts, route samples, operational checks and approval separately for burn-in and permanent promotion. Never test a failure by disrupting production.

Use synthetic fixtures for rehearsal. Keep production records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

### Local synthetic rehearsal, 2026-12-13 UTC

Follow the [production cutover runbook](../../../README.md#production-cutover).
Ran `npm run typecheck`, `deploy/verify-units`, `npm run build` and
`node --test test/cutover.test.js` on Node 22.22.1. Both drills passed
with disposable PostgreSQL 17, separate import, web and worker roles,
a synthetic HTTPS issuer and nginx 1.28 on loopback.

- The frozen canonical origin returned 503 for a write. A changed term
  before apply failed the full check with one differing Entry. Legacy
  routing remained in place. Applying the delta changed one Entry.
  Resume skipped both. The final check matched 2 Collections, 2 Entries,
  4 terms, 1 UI Catalog, 1 pending grant and 1 verified PNG. No missing
  or rejected records, policy reviews or extra Entries. The single public
  generation verified. Queued work, a wrong installation marker, same-size
  file corruption and an extra live pointer each stopped verification.
- Health returned 200. After a synthetic 302 switch,
  `/sp20/canvas.php?sgn=91&sid=9&ui=8` sent no-store and resolved to the
  Brazilian Portuguese Entry with the updated term and PNG. SignMaker
  read the new dictionary mapping. Private `sgn=92&sid=9` and ambiguous
  bare `sid=9` returned 404. The public
  `/signpuddle2.0/data/spml/sgn91.spml` fetch changed from 200 to 404.
  A separate loopback origin still supplied the frozen fixture.
- After write admission, a signed-in writer created one Entry (303).
  Reinstating the freeze and original routing restored the public legacy
  fetch, blocked POST and kept both canonical Entries readable. The new
  Entry appeared in the rebuilt JSON and forced the initial migration
  check to exit 2 with `additionalEntries=1`. Hold writes for reconciliation.
  This exercised routing rollback against the same compatible release,
  with a simulated legacy source. No real cron, PHP, reverse migration or
  Nexus switch was exercised.

All 262 tests passed without skips in `npm test -- --test-concurrency=1`.
This included the 200 synthetic nginx redirect checks (10 destinations,
5 prefixes, GET and HEAD, 302 and 301), public and authorized private
CSV/JSON round trips, withdrawal, dictionary and alphabet consumption,
synthetic claim delivery, browser recovery and isolated restore.

### Live prerequisites and decisions

**Hold.** Login remains at `4d55944` without an authenticated claim
delivery and backfill contract (#18). Leave live binding disabled.
SSH could not resolve `nexus` on port 7577. The anonymous
`npm run smoke:staging -- --check-gate` check failed to confirm Access on
all nine paths across both staging hosts (#23). No credentials were sent.
The local rehearsal cannot satisfy staging or production acceptance.

| Decision | Recorded state | Evidence still required |
| --- | --- | --- |
| Staging acceptance | Blocked | #18 and #23, three verified claim paths through binding, five-prefix matrix including PHP search aliases, public and private CSV/JSON cycles, SignMaker, withdrawal, telemetry, restart, key overlap, outage and restore |
| Production freeze | Unverified, unscheduled | Service and database isolation, storage, Login credentials and registration, restore, consumer owners, real independent job run, window and rollback owner |
| 302 burn-in | No approval, no switch | UTC approval reference, exact release, final inventory comparison and smoke, threshold and observation window |
| Open writes | Not authorized | Read-only smoke, matched baseline, operator decision and first verified write |
| 301 promotion | No approval, remain on hold | Burn-in interval and results for misses, access, integrity, exports, telemetry and jobs, canonical continuity plan and separate dated approval |
| Retire nightly jobs | No changes | Replacement checks per reader and mirror, owner acceptance, retained recovery path and next refresh evidence |
