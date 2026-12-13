# 27: Reauthorize Entry media changes after staging

**Goal:** Let contributors attach, replace and delete media while keeping existing files available when a change loses authorization.

**Blocked by:** [26: Authorize draft changes, Entry publication and deletion](26-authorize-drafts-and-entries.md)

**Status:** resolved

**Model tier recommendation:** astra-high (`-p astra` for private media and public withdrawal)

**Spec:** [Collection Write Authorization Refactor](../../../docs/spec.md#collection-write-authorization-refactor)

## Acceptance Criteria

- [x] Use the shared preflight and Entry preparation from ticket 26. Check upload rights and any required Site Grant before streaming privately, without holding resource locks during the stream. Reserve `add` for the creator's initial attachment and require `edit` otherwise.
- [x] Reauthorize against the locked Collection for attachment, replacement and privileged confirmed deletion. Verify the Entry revision, attachment identity and applicable role under lock in `prepare(ctx)`. Preserve 404/403 and reject policy or revision drift with 409 before recheck.
- [x] Move permanent storage, withdrawal of obsolete public media and exports, metadata changes and revision updates behind the module's recheck. Preserve post-commit publication and old-object cleanup. Discard failed staging and leave prior files intact on denial or expiry.
- [x] Retire the superseded media authorization path and any temporary writer compatibility helpers. Keep media reads and range serving unchanged.

## Verification notes

Use `test/write-auth.test.js` with disposable PostgreSQL and the controllable `SessionStore` stub to distinguish a successful preflight from a denied final write. Assert no permanent put, withdrawal or database change on recheck failure.

Exercise multipart requests and storage effects in `media.test.js`. Change the Site Grant, geography or Entry revision while staging. Check initial versus later attachments, replacement, deletion and public URL reachability. Keep all integration suites green. Use synthetic fixtures only.

## Verification evidence

- `test/media.test.js` pauses multipart requests with a file in private staging. A second connection locks the Collection and Entry immediately. A changed Entry revision, creator or attachment object returns 409 and clears staging. The creator's first attachment uses the add Site Grant. Subsequent uploads require edit.
- The same suite changes the Site Grant and region during replacement. It checks 403 and 409 respectively, unchanged objects and export bytes, and the original image through nginx. An authorized retry publishes a new URL and removes the old URL, object and export. A viewer receives 404 for missing media and 403 for a forbidden change.
- `test/write-auth.test.js` observes ordinary preflight, fresh Site Grant checks on both sides of staging and recheck before permanent storage. Session expiry during replacement and expired confirmation during privileged removal leave the original metadata, Entry and Collection revisions and audit intact. Neither request performs a permanent put or withdrawal. The tests expire authorization as the storage lock is acquired, reject a changed Entry before recheck and force a staging cleanup error without masking the outcome.
- The same suite expires confirmation after withdrawal and checks that the original image and worker-built CSV return on rollback. A confirmed retry removes both and retires the generation. A concurrent restriction prevents restoration after an expired replacement, and only the original object remains on disk.
- `test/media.test.js` checks confirmation and revision before removal, exercises the forms in Chromium with JavaScript disabled and enabled, and verifies private and public GET, HEAD and byte ranges.

`npm run check:ticket -- 51f8285` passed typechecking and all 296 tests with no skips on Node 22, disposable PostgreSQL 17, Chromium and nginx.
