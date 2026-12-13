# 29: Authorize import approval and worker application

**Goal:** Let an administrator approve a reviewed batch and have the worker apply it once, only while the same authority, preview and Collection revisions remain valid.

**Blocked by:** [25: Authorize Collection administration and recovery](25-authorize-collection-administration.md)

**Status:** resolved

**Model tier recommendation:** astra-high (`-p astra` for privileged approval and background writes)

**Spec:** [Collection Write Authorization Refactor](../../../docs/spec.md#collection-write-authorization-refactor)

## Acceptance Criteria

- [x] Use Collection Write Authorization independently for approval, retry and worker apply. Require privileged Collection `admin` and a fresh matching Site Grant when required for the reviewed batch. Preserve owner-only access, recent confirmation and background session deadlines.
- [x] Extend centralized drift checks to compare pinned `content_revision` alongside `policy_revision` for reviewed batches. Preserve retries before a preview exists and idempotent acknowledgements for already accepted approvals.
- [x] Take the Collection lock before the job lock. In `prepare(ctx)` verify the job's owner, target, digest, revisions, permitted state and worker lease as applicable. Reject stale approvals and revision drift with 409 before recheck. A superseded worker cannot change the successor's job.
- [x] Only queue an approved job or apply its batch after the module's recheck. Preserve digest validation, lease protection and atomic Entry changes, content revision, audit and success receipt. Pause for reauthorization on expiry or revocation and fail stale batches without partial publication.

## Verification notes

Extend `test/write-auth.test.js` with disposable PostgreSQL and the controllable `SessionStore` stub. Prove Collection-before-job locking, pinned versus unpinned content behavior, and 409 before recheck on job drift. Fail recheck at approval and application separately and assert no approval transition or Entry changes respectively.

Exercise real approval forms and the worker in `web-import.test.js` with synthetic authority changes, stale previews, duplicate submissions, lease takeover and resumed authorization. Keep all integration suites green. Use synthetic fixtures only.

## Verification evidence

- `test/write-auth.test.js` holds the Collection lock and takes the job lock without waiting. Changes to owner, Collection, digest, either revision, row count, kind, mode or state return 409 on approval before recheck. The worker rejects policy revision drift before recheck and leaves a successor's lease, attempts and progress intact after takeover.
- The same suite changes content under lock. A pinned import stops before preparation and an unpinned write succeeds. Expired confirmation leaves the original preview untouched. Session expiry at application recheck finds the job locked, pauses it and leaves Entries, audit and content revision unchanged.
- `test/web-import.test.js` checks the submitted digest and both revisions, stale approval forms, simultaneous submissions and replay after success. A delayed duplicate that reads the preview before the first submission and finishes UserInfo after worker publication receives the original receipt with one attempt. Pre-preview retry needs recent admin access and tolerates new content. Reviewed approval requires the exact Site Grant role and geography when configured.
- Worker tests exercise fresh authorization, revoked Collection and Site Grants, unchanged idle time, renewed confirmation and resumed approval. A stale Collection or altered staged payload leaves no publication or audit. Concurrent workers including lease takeover produce one Entry, one revision increment, one matching audit record and one success receipt.
- The optional `LONG_IMPORT=1` test for long application runs 34 slow inserts across the 30-second lease deadline and checks all Entries and the completed receipt. The worker renews on its own transaction client while it holds the job lock. The late session closure test forces the final check to fail after renewal and the original deadline. Only the same lease can record the pause, with no Entry, audit or revision change.

`LONG_IMPORT=1 npm run check:ticket -- e09ee84` passed typechecking and all 321 tests without skips on Node 22 and disposable PostgreSQL 17.
