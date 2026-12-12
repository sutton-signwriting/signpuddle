# 24: Rehearse cutover and promote verified redirects

**Goal:** Move signpuddle.org to the Nexus production service with a reversible burn-in and explicit evidence before permanent redirects.

**Blocked by:** [08: Run an independent installation with local accounts](08-run-with-local-accounts.md), [12: Explore frequency and drill down to matching Entries](12-explore-symbol-frequency.md), [15: Lay out columns and customize SVG and PNG](15-print-and-customize-signwriting.md), [18: Bind verified legacy claims to Collection Grants](18-bind-verified-legacy-grants.md), [21: Resolve bookmarks across all five legacy prefixes](21-redirect-legacy-bookmarks.md), [23: Deploy and smoke-test isolated Nexus staging](23-smoke-test-nexus-staging.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Verification and cutover](../../../docs/spec.md#verification-and-cutover)

## Acceptance Criteria

- [ ] Record staging proof of legacy password, email and review claims through binding, bookmark parity across all five prefixes, public and private CSV/JSON cycles and SignMaker consumption. Resolve any missing handoff before cutover.
- [ ] Verify `svc-signpuddle`, its own database and storage, production Login registration and credentials, backups, consumer migration and an independent legacy job rollback path.
- [ ] Rehearse write freeze, final delta import, reconciliation, publication, smoke and rollback. Account for writes accepted after promotion. Document stop conditions and operator decisions.
- [ ] Begin the authorized switch with 302 only. Monitor misses, access, exports and jobs through burn-in. Require recorded approval before 301, keep canonical targets live and retire superseded nightly jobs after replacement verification.

## Verification notes

Run a synthetic rollback drill including a failed gate and interrupted legacy fetch. Record reconciled counts, route samples, operational checks and approval separately for burn-in and permanent promotion. Never test a failure by disrupting production.

Use synthetic fixtures for rehearsal. Keep production records, credentials and hashes out of tests and ticket evidence.
