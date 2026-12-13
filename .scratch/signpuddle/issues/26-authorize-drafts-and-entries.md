# 26: Authorize draft changes, Entry publication and deletion

**Goal:** Let writers save and select versions, publish only the intended draft and delete only the confirmed Entry revision, even when access changes while they wait.

**Blocked by:** [25: Authorize Collection administration and recovery](25-authorize-collection-administration.md)

**Status:** resolved

**Model tier recommendation:** astra-high (`-p astra` for draft ownership and destructive writes)

**Spec:** [Collection Write Authorization Refactor](../../../docs/spec.md#collection-write-authorization-refactor)

## Acceptance Criteria

- [x] Give the writer a shared preflight helper for the pre-publication snapshot and delete confirmation. Reuse the saved draft's snapshot where available. Release locks before contacting Login and repeat authorization for the final change.
- [x] Move the Collection lock and permission checks out of `lockTarget` into Collection Write Authorization. Share one target preparation step across writer operations. Lock the Entry before the owner's draft and verify target, binding, base and selected revisions before recheck. Preserve 404 for a missing Entry and 403 for a visible but forbidden one.
- [x] Use ordinary writes for save, autosave, reconciliation, version selection and confirmed discard. Preserve private late submissions and commit the draft before attempting publication. Only change or consume the selected version after recheck.
- [x] Publish with `add` or `edit` and fresh matching Site Grant when required. On success commit the Entry, terms, projections, audit, eligible activity, content revision and matching draft consumption together. On denial, expiry or conflict retain the saved work.
- [x] Require privileged `manage` for confirmed deletion. Check the Entry revision in preparation. Withdraw public files and tombstone the Entry only inside the authorized commit. Keep existing media callers working until ticket 27.

## Verification notes

Extend `test/write-auth.test.js` with disposable PostgreSQL and the controllable `SessionStore` stub. Race a newer draft or Entry against preparation and assert 409 before recheck. Fail recheck after preparation and verify the exact saved draft survives with no publication, deletion, audit, activity or withdrawal.

Exercise forms and Chromium with JavaScript off and on in `writer.test.js`, including autosave, competing tabs, reauthentication and deletion. Keep the media, translation and other integration suites green. Use synthetic fixtures only.

## Verification evidence

`npm run check:ticket -- a5d0551` passed typechecking and all 287 tests with no skips on Node 22, disposable PostgreSQL 17 and Chromium. This includes the media and translation integration suites.

- `test/write-auth.test.js` checks the session mode for each operation. Saving under a Site Grant requirement still uses an ordinary write. Publication reuses that snapshot. A separate preflight releases both locks before fresh authorization and detects a change of region.
- The same suite waits behind draft and Entry locks. Publication returns 409 before recheck when either the draft or its base Entry changes after saving. Both races preserve the latest saved work. Deletion also rejects a changed Entry before recheck. A missing Entry takes precedence over a missing Site Grant. Expired saves, version choices and discards preserve the submitted fields and the exact saved revision.
- Publication rejects a mismatched role. A failed recheck leaves the draft intact, with no Entry, terms, search projections, audit, activity or content revision change. A successful retry commits all of them and consumes the matching draft. A failed privileged delete skips withdrawal and leaves the Entry and audit unchanged. A successful retry withdraws the confirmed Entry and records the new revision.
- `test/writer.test.js` exercises forms and Chromium with JavaScript disabled and enabled. It covers preview after concurrent discard, autosave, competing tabs, reconciliation, account changes, expiry and reauthentication, fresh edit grants, revoked access, missing versus forbidden Entries, confirmed deletion and failed withdrawal.
