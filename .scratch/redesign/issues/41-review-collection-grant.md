# 41: Review and confirm one Collection Grant

**What to build:** Add a known person, change their level or revoke a Collection Grant after comparing effective access.

**Blocked by:** [30: Edit owned Entries with View and find Mine](30-owner-edit-and-mine.md), [40: Inspect one member’s Collection access](40-split-members.md)

**Status:** resolved

**User stories:** [Spec 65, 67–71](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 21 · Split A `1838f40`

## Acceptance criteria

- [x] Offer Add person for known same-issuer accounts, View, Add, Edit, Manage, Admin and revoke. Review the named person, Collection, before and after levels, public or registered defaults, owner editing and loss of private access. Cancel without changes.
- [x] Bind review to actor, target, policy revision and proposal. Require fresh authorized confirmation through Collection Write Authorization. Block direct unreviewed posts, self-changes and removal of the last enabled administrator. Allow another administrator to act after appointment. Bind step-up to the same administrator with max_age=900 and retain review state privately on SignPuddle.
- [x] After step-up require confirmation again. On drift show current access for new review. On authority loss hide membership. Audit only the confirmed grant, leaving Site Grants, ownership and other Collections unchanged.

## Test requirements

Use two administrators, held locks and two Collections. Test grant, change, revoke, duplicate, tampered and stale proposals, step-up, last administrator and demotion. Inspect private denial and retained public owner edits after revocation.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for reviewed Collection Grant mutations, step-up binding, last-admin protection, and policy revision concurrency. Starting commit `6f7e0bb2e3128a1145b97ea51049df763a964084`.
- The first failing request in `test/admin.test.js` received 303 for an unreviewed grant. Direct posts now return 422. Private access, the policy revision and the audit stay unchanged. The HTTP tests use synthetic identities, isolated HTTPS services and disposable PostgreSQL with restricted roles.
- The admin requests exercise exact known-account selection, all five levels, cancellation, revocation and the explicit and effective levels before and after defaults. They verify one audited change for two concurrent confirmations, rejection of substituted fields, reviews, actors and Collections, private denial and successful publication by a public Entry Owner after revocation.
- The tests cover appointment followed by demotion, self-change denial, fresh Site Grant checks, unavailable UserInfo and loss of membership visibility. `test/local.test.js` checks disabled administrators, revocation with no change to effective access, protection of the remaining administrator and separate operator recovery.
- Held Collection and grant-row locks exercise drift and authentication expiry. The synthetic Login tests in `test/admin.test.js` check `max_age=900`, private return state, a mismatched subject, expiry before the proposal and during confirmation, and rejection of the old confirmation after step-up.
- Playwright Chromium exercises English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. It checks long names, keyboard focus, touch, Back, cancellation, comparison values, stale feedback, a fresh review, confirmation, persistence and horizontal overflow.
- The initial admin, local and write-authorization run passed 95 tests (exit 0). The first `/code-review` of `a043b72` found a grant-row race, loss of early proposals, hidden Collection disclosure, an incorrect private-access warning and missing correction and retry paths. `128eccd` fixes these and shares account selection, rendering and confirmation helpers. The disabled-account regression and ten focused admin regressions passed (exit 0).
- Cumulative review exposed a separate silent-continuation case, missing outcome feedback and incomplete enforcement of required Site Grants on reads and corrections. I stopped the first ticket check between files after 110 passing tests. The new regressions cover token expiry without renewal, local password step-up, denial on losing the required Site Grant, correction and safe retry, and localized confirmation and cancellation notices that clear on reload. `test/navigation.test.js` checks all three return intents and rejects malformed or injected destinations.
- Follow-up review of `54e467a` found that the Nexus proxy omitted the outcome notice and a UserInfo outage during the first proposal lost the retry. I stopped the second check after the admin tests. Both failures reproduced separately. The fix passes all 11 focused tests (exit 0), including the staging and production cookie filters in `test/nexus-nginx.test.js` and a private 503 retry that rechecks the required Site Grant before showing the proposal.
- Final `/code-review` through `477bdac` reported zero outstanding Standards findings and zero outstanding Spec findings.
- `npm run check:ticket -- 6f7e0bb2e3128a1145b97ea51049df763a964084` passed lint, typechecking, build and all 756 serial tests (exit 0). No failures, cancellations, skips or todos. `git diff --check` passed.
- Node emitted experimental SQLite and MockTimers warnings. One `Session cleanup unavailable` message appeared between passing Translate tests 530 and 531. Both passed in isolation without the message (exit 0).
- The README covers migration 034, the web role permissions for both authentication modes and the confirmation flow. No deployment was performed. Lookup remains limited to known same-issuer accounts pending the separate Login integration in ticket 42.
