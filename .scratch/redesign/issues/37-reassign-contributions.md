# 37: Reassign a contributor’s Collection work

**What to build:** Review and transfer all work still owned by one contributor in one authorized Collection.

**Blocked by:** [36: Reassign one Entry independently](36-reassign-entry.md)

**Status:** resolved

**User stories:** [Spec 59, 64](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 06 · Entry reassignment, 08 · Restored rights, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] Select a historical or current contributor and show the Collection, distinct affected Entries, count and recipient. Exclude reassigned and removed work. Keep other Collections outside the operation.
- [x] Bind the reviewed set and ownership versions. Require fresh authority and explicit confirmation again after a challenge. Stop for new review if the set changes.
- [x] Apply the complete set once with auditable old and new owners using the individual transfer rule. Preserve attribution, claims and grants. Show a private completion count.

## Test requirements

Use multi-Collection fixtures and submit a changed set, revoked session, duplicate confirmation and injected rollback. Verify all-or-nothing ownership, audit, Mine and later claim behavior.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for bulk contributor reassignment, reviewed-set/version pinning, and all-or-nothing transactional audit integrity. Starting commit `9130e4dca1a524d53eedea7a181908630cfb957b`.
- The first failing HTTP assertion in `test/writer.test.js` found no Reassign contributions link for a manager. The Collection form now checks Manage and recent sign-in before listing owners. A two-Collection fixture checks the exact reviewed Entries and count, the recipient, excluded work, attribution, grants, both Mine lists, individual old and new owner audits, and private completion feedback.
- HTTP submissions exercise changed membership, deletion, republication, policy changes, a different recipient and ownership changing away and back. A stale set requires another review. An unavailable contributor is cleared while the recipient stays in the form. Tests also check origin, CSRF, revoked Manage, missing Site Grants and session revocation during an Entry lock wait. A forced audit failure leaves ownership versions, Mine and audits intact. Two simultaneous confirmations produce one 303, one 409 and exactly two audit records for two Entries.
- `test/legacy-claims.test.js` imports synthetic historical ownership through the restricted CLI. Two exact names differing by a trailing space overlap on one Entry. The chooser and review distinguish the names, while the audits retain their exact values. Import resume and later signed Account Claims preserve reassigned work and original credit. Only the other Collection’s still-owned Entry transfers on claim.
- `test/writer.test.js`, `test/local.test.js` and `test/navigation.test.js` cover OIDC step-up, continuation, automatic credential rotation, local password confirmation and accepted and rejected localized returns. Completed challenges invalidate prior reviews. Background renewal keeps a valid review usable. `test/nexus-release.test.js` checks migration and runtime grant replay and restricts session revision updates to the web role.
- Playwright Chromium covers English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. Assertions cover long terms, overflow, Back, touch, keyboard focus, corrected input, cancellation, confirmation and a focused completion count that clears on reload.
- The initial 21 focused reassignment tests passed (exit 0). The Standards review of `522e3ed` found a stale contributor retry loop, missing authentication coverage and duplicated form handling in tests. The Spec review found indistinguishable whitespace and an unnecessary conflict after automatic token rotation. Regression tests reproduced the stale chooser, ambiguous name and 409 on renewal. `dc6e589` addresses all five findings.
- The expanded focused run hit the local sign-in rate limit in an existing return test. Moving the new invalid return request to its own reassignment scenario kept the application limit intact. All four affected local and historical tests then passed (exit 0).
- Cumulative `/code-review` through `dc6e589` reported zero outstanding Standards findings and zero outstanding Spec findings. `git diff --check` passed.
- `npm run check:ticket -- 9130e4dca1a524d53eedea7a181908630cfb957b` on `dc6e589` passed lint, typechecking, build and all 718 serial tests (exit 0). No failures, cancellations, skips or todos.
- Node emitted experimental SQLite and MockTimers warnings. Two `Session cleanup unavailable` messages appeared during passing Translate and SignMaker cases, as recorded on earlier tickets. All four adjacent cases passed separately without the warning (exit 0). One isolated Translate attempt first encountered Chromium `ERR_NETWORK_CHANGED` on loopback and passed after spacing the disposable database runs.
- Testing used disposable PostgreSQL, isolated HTTPS services and synthetic data. Deployment requires migration 033 and the updated web role grants in `deploy/runtime.sql` or the independent installation instructions in `README.md`. No deployment was performed.
