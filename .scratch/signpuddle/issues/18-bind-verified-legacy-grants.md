# 18: Bind verified legacy claims to Collection Grants

**Goal:** Restore a returning writer’s pending rights only when Login has verified the exact legacy username.

**Blocked by:** [17: Migrate a legacy Collection with a replayable CLI](17-migrate-legacy-collections.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Legacy claim handoff](../../../docs/spec.md#legacy-claim-handoff)

**External dependency:** Login must supply an authenticated claim handoff. Synthetic consumer work can proceed independently.

## Acceptance Criteria

- [ ] Link users to Login’s claim flow. Establish a trusted Login-owned delivery and backfill contract for source, username, issuer, subject and evidence. The current UserInfo contract supplies no such proof.
- [ ] Implement the SignPuddle consumer against synthetic verified deliveries first. Keep the live path disabled until the external handoff is available and verified. Never query Login tables or accept browser claims.
- [ ] Resolve exact pending matches transactionally and audit the binding. Support multiple names per account, claim-before-import, duplicate delivery and import-before-claim. Never restore a revoked grant on replay.
- [ ] Keep unverified, conflicting or mismatched records inactive for review. Preserve existing local overrides.

## Verification notes

Exercise valid, tampered, replayed and conflicting synthetic deliveries and a second issuer with the same sub. Verify the agreed handoff against a Login-owned test source before enabling it. Ticket 24 requires full staging evidence for password proof, email recovery and reviewed conflict through to the intended Collection.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
