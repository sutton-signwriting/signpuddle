# 18: Bind verified legacy claims to Collection Grants

**Goal:** Restore a returning writer’s pending rights only when Login has verified the exact legacy username.

**Blocked by:** [17: Migrate a legacy Collection with a replayable CLI](17-migrate-legacy-collections.md)

**Status:** open

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — security-critical legacy claim binding and Login partner contract boundary)

**Model tier recommendation:** astra-high

**Spec:** [Legacy claim handoff](../../../docs/spec.md#legacy-claim-handoff)

**External dependency:** Login must supply an authenticated claim handoff. Synthetic consumer work can proceed independently.

## Acceptance Criteria

- [ ] Link users to Login’s claim flow. Establish a trusted Login-owned delivery and backfill contract for source, username, issuer, subject and evidence. The current UserInfo contract supplies no such proof.
- [x] Implement the SignPuddle consumer against synthetic verified deliveries first. Keep the live path disabled until the external handoff is available and verified. Never query Login tables or accept browser claims.
- [x] Resolve exact pending matches transactionally and audit the binding. Support multiple names per account, claim-before-import, duplicate delivery and import-before-claim. Never restore a revoked grant on replay.
- [x] Keep unverified, conflicting or mismatched records inactive for review. Preserve existing local overrides.

## Verification notes

Exercise valid, tampered, replayed and conflicting synthetic deliveries and a second issuer with the same sub. Verify the agreed handoff against a Login-owned test source before enabling it. Ticket 24 requires full staging evidence for password proof, email recovery and reviewed conflict through to the intended Collection.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

Implemented in `92fa0b6`, reviewed against `ded161f` and corrected in `c86c312`.
The verified claim consumer is synthetic only. The Nexus session link uses Login's localized
`/connect-signpuddle` route. Login at `4d55944` has no authenticated delivery or backfill
source. The proposed contract is in [README.md](../../../README.md#proposed-login-handoff).
The first criterion remains open pending agreement and verification against a Login-owned
test source. Keep delivery disabled. Ticket 24 still needs staging evidence for password
proof, email recovery and reviewed conflict through to the intended Collection.

Ran `npm run typecheck`, focused claim tests, and
`npm run build && node --test test/legacy-claims.test.js test/import.test.js test/login.test.js test/local.test.js`.
All 72 focused tests passed on Node 22.22.1 with disposable PostgreSQL 17.
The full `npm test` run passed all 195 tests. An earlier run timed out waiting
for the autosave browser status. The test passed in isolation and in the unchanged rerun.
The synthetic provider used a dedicated signing key and separate non-owner consumer
and import roles. Tests covered both arrival orders, exact names, multiple names,
issuer isolation, concurrent duplicates, tampered and conflicting proof, changed
levels, local overrides, revocations, audit rollback, retries and CLI reconciliation.
No Login tables, live credentials or legacy records were used.

## Standards

The review identified three standards issues and one maintainability concern.
The review table now uses a UUID primary key and a unique digest. Tests control
delivery age, verify cross-issuer denial during backfill and bind the SQLite
fixture parameters. Sessions and claims share transaction cleanup.

## Spec

The review identified one external dependency and two implementation issues.
Malformed deliveries now enter review without throwing. The UUID correction
also addresses the schema finding. The Login agreement and test feed remain
outstanding. No scope additions were identified.
