# 25: Authorize Collection administration and recovery

**Goal:** Let administrators change an existing Collection or recover an orphaned one without acting on stale authority or withdrawing files after confirmation expires.

**Blocked by:** None

**Status:** resolved

**Model tier recommendation:** astra-high (`-p astra` for grant boundaries and recovery)

**Spec:** [Collection Write Authorization Refactor](../../../docs/spec.md#collection-write-authorization-refactor)

## Acceptance Criteria

- [x] Introduce Collection Write Authorization through privileged administration. Enter `sessions.write(...)`, lock the Collection `FOR UPDATE`, reload the actor's `CollectionPolicySnapshot`, check authority and drift, run optional read-only `prepare(ctx)`, await `recheck()` and only then invoke `commit(ctx)` on the same client. The module owns the recheck. Keep external calls outside resource locks and preserve both session adapters' final checks.
- [x] Require `manage` for metadata and export refresh and `admin` for policy, grants, alphabet and archive. Enforce the exact applicable Site Grant when required. Return 404 for hidden or absent targets, 403 for visible but insufficient access or missing required Site Grant.
- [x] Compare submitted and previous policy revisions and centralize drift checks for `policy_revision`, `require_site_grant`, `country` and `region`. Return 409 before recheck for drift, including geography that changes grant coverage. Ignore unpinned content changes.
- [x] In explicit `recover` mode use `authority.canCreateAndRecover` without an existing Collection Grant. Require the same lock, drift check and recheck for a fresh global admin or local operator. Only the audited self-grant opens private access. Preserve non-disclosure for denied recovery.
- [x] Preserve last-admin protection, audit and fail-closed withdrawal before restriction or archive. Leave new Collection creation and private export enqueue unchanged.

## Verification notes

Start `test/write-auth.test.js` with disposable PostgreSQL and a controllable `SessionStore` stub. Block the Collection lock, change access, then release it to prove a fresh read. Cover 404/403, exact role and scope, each drift field and both outcomes of recovery. Observe preparation, recheck and commit in order. Expire confirmation or session at recheck and assert zero commit calls, database changes or `withdraw` calls.

Exercise ordinary forms and persisted grants, audit and withdrawal through `admin.test.js` and `local.test.js`. Keep all integration suites green. Use synthetic fixtures only.

## Verification evidence

All 59 focused tests passed on Node 22 with disposable PostgreSQL 17 and synthetic accounts. `npm run check:ticket -- 6d568d9` passed typechecking and all 278 tests with no skips.

- `test/write-auth.test.js` observes the privileged session client, the locked snapshot, prepared state and the order of preparation, recheck and commit. An unpinned content change succeeds. Expired confirmation and session expiry each leave the Collection and audit unchanged and skip commit and withdrawal.
- The same suite blocks the Collection lock and changes grants. Losing private access hides even a stale revision (404), while a visible demotion denies administration (403) and retains management. Absent and archived targets return 404. Each submitted or previous revision mismatch, Site Grant requirement change, country change and region change returns 409 before preparation or recheck.
- `test/admin.test.js` verifies fresh exact roles for metadata, policy, grants, alphabet and archive against stored geography. Denials leave no audit or withdrawal. The form tests cover last-admin protection, failed withdrawal, restriction, archive, expiry behind a lock and rollback at the adapter's final check. `test/exports.test.js` verifies a manager's refresh requires the exact manage Site Grant when configured and records one successful audit.
- The contract and OIDC form tests cover denied, stale, expired and successful recovery, including indistinguishable missing and private targets during a UserInfo outage. `test/local.test.js` verifies a stale operator form leaves the Collection private and a fresh recovery persists the operator's self-grant and matching audit revision.
