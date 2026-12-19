# 32: Restore each Collection’s highest historical grant

**What to build:** Make a new verified name restore the right Collection access through the existing isolated consumer before exposing a live endpoint.

**Blocked by:** None (can start immediately)

**Status:** resolved

**User stories:** [Spec 60–63](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 21 · Split A `1838f40`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] For a distinct claim, consider only Collections for which this exact new name has eligible historical grants. Rank all verified names of this issuer and subject there, including previously bound levels through Manage and Admin.
- [x] Replace the old local-override and revocation veto. Restore automatically after revocation or downgrade, preserve a higher current grant and leave unrelated Collections and Site Grants alone. Retain checkpoint mismatch protection.
- [x] Serialize competing claims and administrator changes. Commit grant, disposition, policy revision, matching checkpoint and audit together. A matching repeat or ordinary backfill cannot reapply a consumed effect.

## Test requirements

Use the restricted legacy claim and import fixtures. Try Edit then Admin and the reverse, revoke Admin then claim a qualifying lower name, claim an unrelated name and replay the original. Check actual access, audit count, drift and rollback.

Use synthetic data only and isolate all test services. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for historical grant restoration, serialization, and checkpoint mismatch protection. Starting commit `411536fd990b67a0410cb1c9251021c3ce3b09ec`.
- The first failing assertion in `test/legacy-claims.test.js` found no access after revoked Admin and a new Edit claim. The restricted consumer now restores Admin in that case. An unrelated name restores Manage only in its own Collection. Replaying a matching delivery leaves later revocations in force.
- The local HTTPS test follows a signed-in session from hidden access through Edit to Admin. It checks the private Collection and administration responses, another issuer with the same subject, unchanged Site Grants, and continued denial for anonymous visitors and the unrelated Collection. Separate assertions cover inactive Collections, stronger local grants, downgrades and grant provenance.
- Two claims wait for a held administrator transaction. The audit shows both claims observed the serialized policy changes. A later revocation survives retries and backfill. The CLI still reports a conflict on local drift. Tests check grant revision and digest mismatches, unrelated and drifted Collection checkpoints, identical import replay, and backfill after import.
- A forced failure on the second Collection’s audit rolls back the binding, grants, dispositions, policy revisions, checkpoints and audits across both Collections. A retry succeeds once per Collection. All 17 focused claim tests passed (exit 0).
- `/code-review` of `34d88f1` identified a replay gap when one name was verified before import and another afterward. A regression test reproduced backfill undoing a revocation. `f4a0106` consumes each valid pending name ranked in the same transaction and records each binding’s audit and revision. It also addresses the Standards review by checking denied HTTPS response bodies, unchanged grants and policy revisions, and clarifying the administrator fixture’s name.
- Final Standards and Spec reviews each reported zero outstanding findings. After stopping the initial check for review fixes, `npm run check:ticket -- 411536fd990b67a0410cb1c9251021c3ce3b09ec` passed lint, typechecking, build and all 672 serial tests (exit 0). No failures, skips, cancellations or todos. `git diff --check` passed.
- Node emitted experimental SQLite and MockTimers warnings. The suite logged three `Session cleanup unavailable` messages during the writer tests. All six adjacent writer cases passed again in isolation without those messages (exit 0).
- Only synthetic data and isolated services were used. The restricted consumer fixture uses the updated `db/claim-grants.sql` privileges to record the origin of upgraded grants. No live claim endpoint or deployment was enabled.
