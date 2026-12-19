# 36: Reassign one Entry independently

**What to build:** Let a manager or administrator hand one historical or current Entry to another person without changing credit or permissions.

**Blocked by:** [33: Transfer still-owned Entries on a claim](33-transfer-claimed-entries.md)

**Status:** resolved

**User stories:** [Spec 58–59, 64](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 06 · Entry reassignment, 08 · Restored rights, 20 · Split Entry `3f5d433`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] Show the authorized Entry, current owner and an unambiguous same-issuer recipient. Review and confirm or cancel. Explain that the recipient still needs Collection visibility.
- [x] Require current Manage, applicable site authority and recent sign-in. Pin owner and revision, lock and audit the transfer through Collection Write Authorization. Preserve drafts for their authors and invalidate obsolete owner edits.
- [x] Update Mine and ordinary edit controls. Keep credit, account links, name reservations and grants unchanged. Never let import replay or a later historical claim overwrite the assignment.

## Test requirements

Exercise manager forms for unresolved historical ownership and current people. Race a stale edit or claim, change the target and revoke Manage during review. Check no transfer on cancellation or denial and correct old and new owner access.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for manager-authorized Entry reassignment, revision pinning, race and claim protection, and audit integrity. Starting commit `b1a22699fb12da12d4563fc701c4507b0c02f161`.
- The first failing HTTP assertion in `test/writer.test.js` found no Reassign Entry link for a manager. Subsequent tests exercise Manage and Admin, recent sign-in, exact same-issuer Account IDs, origin and CSRF, explicit confirmation, changed recipients and Entries, replay, policy drift, revoked access, and the required Site Grant role and region. A recipient without View cannot open private work. Mine and ordinary Edit move to the new owner while credit, content, grants and the previous writer’s private draft stay intact.
- Separate connections hold Collection and Entry locks while a grant changes, a publication wins or recent sign-in expires. A forced audit failure preserves the owner and creates no audit. The retry opens a new review. The successful audit identifies the actor, Collection, Entry, published revision and both owners. A separate ownership revision protects manager reviews and owner-dependent edit forms even after ownership changes back. The stale submission remains recoverable.
- `test/legacy-claims.test.js` uses restricted CLI import, manager forms and signed deliveries. The review shows trusted historical names. Import resume and a later claim through an alias leave the reassignment intact. A claim that wins before confirmation invalidates the review. Assertions check original credit, binding names, transfer records and the historical audit. No Login linking or reservation changes are involved.
- `test/local.test.js` holds an account disable in progress and verifies that confirmation waits, rejects the disabled recipient and preserves the previous owner without an audit. An enabled local recipient can edit. `test/nexus-release.test.js` checks migration replay, restricted web access through the two new views and denial of those views to other runtime roles.
- Playwright Chromium exercises English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. It checks touch, keyboard, Back, long terms, overflow, localized errors, preserved input, cancellation, confirmation and a focused success message that clears on reload.
- All 12 initial focused tests passed (exit 0). `/code-review` of `4ecb0ef` found lost retry input, incomplete denial assertions, a local disable race, repeated test code, a stale owner form after an ownership round trip and missing success feedback. The regression test reproduced the obsolete publication with a 303. `f824417` rejects it with 409, keeps the private copy, serializes account disablement, preserves retry input for review, shares form handling in tests and adds completion feedback. The cumulative Standards and Spec reviews each reported zero outstanding findings.
- The first full check exposed a migration fixture that deferred migration 029 while trying to apply 032. I stopped the run after the browse file. `5932c03` defers the dependent migration in that fixture and verifies that both an existing owner and an unowned Entry start at ownership revision zero. The focused migration regression passed (exit 0).
- `npm run check:ticket -- b1a22699fb12da12d4563fc701c4507b0c02f161` on `5932c03` passed lint, typechecking, build and 706 serial tests (exit 0). No failures, cancellations, skips or todos. Both reviewers cleared the migration fixture change. `git diff --check` passed.
- Node emitted experimental SQLite and MockTimers warnings. The full run logged two `Session cleanup unavailable` messages near Translate and SignMaker tests. All four adjacent cases passed together (exit 0), with one cleanup warning in Translate. Each Translate case passed separately without the warning (exit 0). Ticket 34 records the same intermittent warning on an earlier baseline.
- Testing used synthetic accounts, isolated HTTPS services and disposable PostgreSQL. Deployment requires migration 032 and the updated web grants in `deploy/runtime.sql` or the independent installation instructions in `README.md`. No deployment was performed.
