# 09: Resume a draft and publish an Entry

**Goal:** Let a writer create or revise an Entry in plain FSW, recover unfinished work after sign-in and publish exactly the chosen revision.

**Blocked by:** [07: Create a Collection and administer its access](07-administer-collection-access.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — security-critical draft ownership, revision-checked publication, and write RBAC)

**Model tier recommendation:** astra-high

**Spec:** [Drafts and saves](../../../docs/spec.md#drafts-and-saves)

## Acceptance Criteria

- [x] Provide no-JS create, preview, draft, resume, edit, cancel, discard and confirmed delete flows. Protect writes against CSRF and enforce add, edit and manage levels with recent authentication for deletes.
- [x] Persist bounded draft state by owner `(iss, sub)` and target independent of sessions. Add visible autosave state with JS. Use a single-use writer-bound recovery form for late submissions without granting expired sessions access.
- [x] Recheck current grants, required fresh site authority, session, Entry and draft revisions on publish. Commit terms, attribution and revisions with draft consumption. Retain work on conflict, denial or outage.
- [x] Use tombstones and remove deleted Entries from counts and reads. Provide shareable links and keep draft payloads out of URLs, shared caches and Login.

## Verification notes

Reproduce Login’s writer fixture with both site and Collection checks. Expire tokens and both sessions, change profile, then switch account and issuer in one browser. Test recovery, revoked grants, conflicting tabs and expiry while waiting for a write lock.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck`, `npm run build && node --test test/writer.test.js`, the local writer test and `npm test` passed. All 98 tests used synthetic fixtures on Node 22, including disposable PostgreSQL 17 with a non-owner web role.
- Chromium covered no-JS preview, save, cancel, resume, publish, edit, discard and confirmed deletion. The JS test checked autosave status, unchanged idle time and publication during a pending save.
- Synthetic HTTPS issuers exercised token expiry, invalid-token continuation, outage, changed profile, account and issuer switching, silent return, recovery after session loss, replay, stale grants and geography. A controlled clock expired the session behind the Entry lock. Competing tabs and a save during UserInfo did not publish a stale revision.
- Deploy migration 008 and the writer grants in README.md. The optional additional Site Grant check is off by default. Tickets 11, 16, 20 and 22 cover sign projections, media, export publication and activity. Real Login session expiry and proxy checks remain for staging in ticket 23.
- After review, `npm run typecheck` and `npm test` passed with 104 tests. Regressions cover protected late submissions after cookie rotation, Login's synthetic `login_required` response followed by application expiry and restart, publication while autosaving, recovery controls after autosave, stale draft status, multiline terms with language tags, localized throttling, field validation and missing Entry responses. Use the final README grants for migration 008.
