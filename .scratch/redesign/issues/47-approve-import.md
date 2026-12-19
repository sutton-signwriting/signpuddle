# 47: Approve, resume and verify an import

**What to build:** Approve the reviewed batch and follow it through pauses, retry or completion.

**Blocked by:** [46: Upload and inspect a private import](46-review-import.md)

**Status:** resolved

**User stories:** [Spec 76–77](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage

## Acceptance criteria

- [x] Show approval only for a valid current preview. Bind digest, job, actor, Collection and policy and content revisions. Explain stale and expired previews and require review again after renewal.
- [x] Reauthorize approval and application separately. Display progress, paused authorization, safe failure and bounded retry. Preserve Worker Lease checks and background session limits.
- [x] Apply all rows once or none, with a completion receipt and updated search results. A stale worker cannot replace its successor. Retrieving a receipt never repeats application.

## Test requirements

Drive ordinary approval and status forms plus worker entry points. Race policy and content changes, expired session, lease takeover, duplicate approval and restart. Verify applied counts, retained credit and no partial updates.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for import approval binding, separate reauthorization, Worker Lease takeover safety and atomic all-or-nothing application. Starting commit `318d9b439b4eab54ba9224cdf9e7d33e648a54d4`.
- The first failing HTTP test submitted one preview’s approval to an identical second job and received 303. `test/web-import.test.js` now holds the timestamps equal too and expects 409 with both previews unchanged. It checks forged fields, another admin, Collection and issuer isolation, stale policy and content, expiry before and after cleanup, and duplicate approvals during UserInfo and after completion. `test/write-auth.test.js` verifies the deadline even for a matching review and checks final authorization after waiting for locks.
- The browser and worker each authorize the reviewed batch. Tests cover expired access on submission, OIDC continuation and step-up, local password confirmation in `test/local.test.js`, renewed authorization between approval and application, revoked grants, unchanged idle time and bounded retries. Migration 037 adds the approval marker. Previously queued applications without one pause for review. `test/nexus-release.test.js` checks that the web role can record it and the worker can read it but cannot replace it.
- `test/web-import.test.js` kills the worker during the second Entry, checks rollback from a separate connection and restarts the worker to obtain two applied Entries and one audit. Worker takeover, digest failure, late session closure and `test/worker-lease.test.js` cover fencing and rollback. Create and update checks verify word and sign search, original credit and ownership. Repeated receipt reads after cleanup and a later edit retain the applied count, job ID, digest and resulting revision.
- Chromium covers English, pt-BR and RTL Arabic with JavaScript off and on at 390 × 844, 768 × 1024 and 1440 × 900. Checks include keyboard focus, touch, long names, overflow, step-up and renewed approval, manual retry, stale update recovery with SWU and JSON retained, and Back to the completion receipt.
- The three optional `LONG_IMPORT=1` tests passed (exit 0). The 500-Entry upload returned 202 in 34 ms. A replacement validator kept the lease through a 103-second wait. Slow application committed all 34 Entries and late session closure rolled back the batch.
- `/code-review` against the starting commit covered `05ccf36` and `334c60d`. Standards found four gaps in recovery and test coverage, plus duplicated browser setup. Spec found four gaps in silent continuation, retained upload choices, checksum feedback and Back coverage. The fixes include fresh browser sessions after an earlier idle-time test expired the shared session. Both reviewers confirmed zero outstanding findings.
- `npm run check:ticket -- 318d9b439b4eab54ba9224cdf9e7d33e648a54d4` passed lint, typechecking, build and all 813 serial tests (exit 0). Zero failures, cancellations, skips or todos. Node reported experimental SQLite and MockTimers warnings. `git diff --check` passed. All checks used isolated services and synthetic data.
