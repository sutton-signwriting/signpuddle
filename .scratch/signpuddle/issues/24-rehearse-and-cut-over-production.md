# 24: Rehearse cutover and promote verified redirects

**Goal:** Move signpuddle.org to the Nexus production service with a reversible burn-in and explicit evidence before permanent redirects.

**Blocked by:** [08: Run an independent installation with local accounts](08-run-with-local-accounts.md), [12: Explore frequency and drill down to matching Entries](12-explore-symbol-frequency.md), [15: Lay out columns and customize SVG and PNG](15-print-and-customize-signwriting.md), [18: Bind verified legacy claims to Collection Grants](18-bind-verified-legacy-grants.md), [21: Resolve bookmarks across all five legacy prefixes](21-redirect-legacy-bookmarks.md), [23: Deploy and smoke-test isolated Nexus staging](23-smoke-test-nexus-staging.md)

**Status:** ready-for-human

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — production cutover freeze, delta reconciliation, and rollback rehearsal)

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

- The legacy fixture accepted a final term change, then returned 503
  for a write after freeze and on rollback. The frozen canonical origin
  also blocked a write. Before apply the full check correctly failed
  with one differing Entry. Legacy
  routing remained in place. Applying the delta changed one Entry.
  Resume skipped both. The final check matched 2 Collections, 2 Entries,
  4 terms, 1 UI Catalog, 1 pending grant and 1 verified PNG. No missing
  or rejected records, policy reviews or extra Collections or Entries.
  The single public generation verified. Queued work, a wrong installation
  marker, same-size file corruption and incorrect or extra live pointers
  each stopped verification.
- Health returned 200. After a synthetic 302 switch,
  `/sp20/canvas.php?sgn=91&sid=9&ui=8` sent no-store and resolved to the
  Brazilian Portuguese Entry with the updated term and PNG. SignMaker
  read the updated dictionary and the seeded alphabet. Private
  `sgn=92&sid=9` and ambiguous bare `sid=9` returned 404. The public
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

The initial serial suite passed all 262 tests. After review,
`npm run typecheck`, `deploy/verify-units` and all 263 tests in
`npm test -- --test-concurrency=2` passed without skips. This included the 200 synthetic nginx redirect checks (10 destinations,
5 prefixes, GET and HEAD, 302 and 301), public and authorized private
CSV/JSON round trips, withdrawal, dictionary and alphabet consumption,
synthetic claim delivery, browser recovery and isolated restore.

### Isolated production settings

In a disposable Debian 13 `postgres:17` container with networking disabled,
`deploy/start production migrate` applied through 019. The production
reconcile, web and worker commands ran directly as `svc-signpuddle` with
a mode-700 data root, synthetic credentials and demo Collections.
PostgreSQL showed `signpuddle_web` and `signpuddle_worker` on database
`signpuddle` via loopback. Health on 3100 returned 200, both export jobs
succeeded and the public JSON was nonempty. After stopping the processes,
`pg_dump -Fc` and `deploy/restore production` restored one public Entry
and zero sessions to `signpuddle_restore`. The pg driver repeated the
pgpass deprecation warning recorded in #23. This did not exercise systemd
enforcement, a live backup, real credentials or external services.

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

## Standards

Review of `704a0f4` against `1eb595a` found that the freeze blocked browser
sign-out and lost the staging noindex header on 503. Both environments now
exercise both modes, with sign-out available and the public back-channel
path denied. Invalid live pointers now fail comparison, while storage I/O
errors stop verification and reconciliation. The rehearsal derives routing
and write access from the phase to avoid contradictory flags.

## Spec

Review found that interactive alphabet configuration would invalidate
the import revision, that the legacy fixture never demonstrated a freeze
and that an empty additional Collection could escape comparison. The
offline seed now imports an approved alphabet without advancing policy.
Tests cover private, missing, duplicate and overwrite attempts. The
drill checks a final legacy write and subsequent denial, the extra
Collection check and actual SignMaker consumption of both feeds.
Production and Nexus acceptance remain blocked as recorded above.

The review raised three standards findings, led by blocked sign-out, and
one readability suggestion. Three local spec gaps, led by the alphabet
conflict, were corrected. The fourth spec finding remains open because
it requires live staging, production checks and authorized promotion.
