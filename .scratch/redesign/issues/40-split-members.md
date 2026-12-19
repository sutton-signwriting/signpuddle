# 40: Inspect one member’s Collection access

**What to build:** Select one member in Split A and see how their existing access is determined.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** resolved

**User stories:** [Spec 65–66, 68–69, 71](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 21 · Split A `1838f40`

## Acceptance criteria

- [x] Offer a current Admin the member list beside one person’s details, or a separate detail with return on phones. Support paging, empty state and selection by exact known same-issuer account identifier. Distinguish the Global Account UUID from the internal principal key.
- [x] Show the named Collection, explicit grant and applicable defaults. Explain private boundaries. Mark remote Site Grant details unavailable until supported. Link only to paired Login’s localized Site privileges screen. Keep local administration independent. Use the supported /{locale}/admin/grants destination on Login.
- [x] Prevent self-grant changes on the server and make self read-only. Preserve explicit recovery separately. Restrict roster, search, selection and responses after loss of Admin. No public directory, emails or cross-issuer enumeration.

## Test requirements

Exercise admin reads and forged self-change posts, including multiple administrators. Revoke access between list and detail. Check mobile return, empty states and private denial even for a regional Site Grant.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the execution profile for Admin-only Split A member access inspection, self-grant protection, and cross-issuer/private boundary enforcement. Starting commit `cbabb570b56b306a7a6511ac88ae8e3587a63c1d`.
- The first failing request in `test/admin.test.js` returned 303 when an Admin forged their own revocation with a second Admin present. Self-changes now return 409 through both the existing principal key and the Global Account subject form. Authorized reads, policy revisions and audit events show no change. The separate explicit recovery and last-admin tests still pass.
- The admin requests verify paged UUID-only membership, exact same-issuer lookup, equivalent misses for foreign and unknown accounts apart from the submitted value, exclusion of emails and internal keys, invalid and empty results, self read-only details and denial after demotion behind a Collection lock. The private regional Admin case verifies hidden responses, public and signed-in defaults, explicit grants, effective access and Entry Owner editing.
- `test/login.test.js` checks the distinct identifiers in My session and the paired staging Login link to `/ar/admin/grants`. The custom issuer test omits that link. `test/local.test.js` checks independent local IDs, disabled accounts, explicit recovery, foreign identity rejection and the absence of Login controls.
- Chromium in `test/admin.test.js` exercises English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. It covers long labels, selection, touch, keyboard focus, validation and correction, paging, language switches, Back, separate phone return and side-by-side positioning without overflow.
- The initial admin, local and Login run passed all 101 tests (exit 0). The first `/code-review` of `82ea369` identified lost correction values, duplicated owner policy, incomplete denied-write evidence, repeated fixture ID extraction, a confirmation deadline crossed while waiting, missing return anchors and disabled accounts shown as active.
- `a137a11` rechecks recent sign-in after waiting without requesting UserInfo, uses the shared Entry Owner rule, and distinguishes disabled local accounts from their retained grants. Chromium checks return to the selected row or the lookup field for off-page and ungranted people. It also submits the selected person’s grant form and checks the result after reload.
- Cumulative review found two remaining correction cases and incomplete assertions for rejected identifiers. I stopped the initial ticket check between files and restarted it after `228006e`. The five focused regressions passed (exit 0), including safe typos, valid UUID misses and unchanged grants after mixed or wrong-issuer submissions. Final `/code-review` through `228006e` reported zero outstanding Standards findings and zero outstanding Spec findings.
- `npm run check:ticket -- cbabb570b56b306a7a6511ac88ae8e3587a63c1d` passed lint, typechecking, build and all 743 serial tests (exit 0). No failures, cancellations, skips or todos. `git diff --check` passed.
- Node emitted experimental SQLite and MockTimers warnings. One `Session cleanup unavailable` message appeared between passing Translate tests 517 and 518. Both passed again in isolation without that message (exit 0).
- Checks used synthetic data and isolated services. No deployment was performed. Other-person Site Grant details remain unavailable pending the approved Login integration in ticket 42.
