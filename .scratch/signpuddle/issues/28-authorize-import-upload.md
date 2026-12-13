# 28: Authorize import upload and enqueue atomically

**Goal:** Give a Collection administrator one private status link for a complete upload and leave no chunks or job behind when authorization fails.

**Blocked by:** [25: Authorize Collection administration and recovery](25-authorize-collection-administration.md)

**Status:** resolved

**Model tier recommendation:** astra-high (`-p astra` for transaction binding and post-stream authorization)

**Spec:** [Collection Write Authorization Refactor](../../../docs/spec.md#collection-write-authorization-refactor)

## Acceptance Criteria

- [x] Stream CSV or JSON chunks into the existing private transaction before taking session and Collection locks. Allow an optional caller-supplied `PoolClient` only for `ordinary` writes. Pass it through `sessions.write(...)` for the entire authorization and enqueue operation. Leave transaction completion to the caller.
- [x] Reload Collection `admin` access after streaming. Return 404 for hidden targets, 403 for visible demotion and 409 on applicable policy drift. On denial, expiry or enqueue failure roll back input and job together.
- [x] Insert the job only in `commit(ctx)` after recheck. Preserve 202 and the private status link, reuse the receipt for an identical retry without duplicate chunks, and reject conflicting reuse with 409.

## Verification notes

Extend `test/write-auth.test.js` with disposable PostgreSQL and the controllable `SessionStore` stub. Verify the supplied client sees the uncommitted input and job, a second connection sees neither, and outer rollback removes both. Confirm successful outer commit exposes both together.

Use multipart requests in `web-import.test.js` for post-stream demotion, expiry and retry. Inspect input and job rows as well as HTTP responses. Keep all integration suites green. Use synthetic fixtures only.

## Verification evidence

- `test/write-auth.test.js` verifies preparation, recheck and commit on the supplied ordinary client. A second connection sees neither input nor job until the caller commits and sees neither after rollback. Expiry at recheck skips enqueue and leaves rollback to the caller. Site and privileged writes reject a supplied client.
- `test/web-import.test.js` pauses a multipart upload at the first chunk and takes both session and Collection locks without waiting. Policy revision and Site Grant requirement changes return 409, visible demotion returns 403, lost private access returns 404 and session expiry returns 401. Each leaves no receipt, input or job. An unpinned content change still permits upload with ordinary admin access.
- The same suite closes the session immediately after job insertion and checks that the final adapter check rolls back both tables. A failed insertion returns 503 and permits a retry with the same key.
- Concurrent identical uploads return 202 with the same private status link. Changed bytes, encoding, format or create/update mode return 409. The persisted job ID and reconstructed bytes match the single original upload.
- Review coverage in `test/web-import.test.js` replays two historical receipts that share a key across modes. Each retry returns the matching link and a changed payload leaves both jobs and their inputs intact. A different Collection and the same subject from another issuer both return 404 for the original receipt, even with admin access.

`npm run check:ticket -- a405bd5` passed typechecking and all 308 tests with no skips on Node 22 and disposable PostgreSQL 17.
