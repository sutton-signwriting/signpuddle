# 09: Resume a draft and publish an Entry

**Goal:** Let a writer create or revise an Entry in plain FSW, recover unfinished work after sign-in and publish exactly the chosen revision.

**Blocked by:** [07: Create a Collection and administer its access](07-administer-collection-access.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Drafts and saves](../../../docs/spec.md#drafts-and-saves)

## Acceptance Criteria

- [ ] Provide no-JS create, preview, draft, resume, edit, cancel, discard and confirmed delete flows. Protect writes against CSRF and enforce add, edit and manage levels with recent authentication for deletes.
- [ ] Persist bounded draft state by owner `(iss, sub)` and target independent of sessions. Add visible autosave state with JS. Use a single-use writer-bound recovery form for late submissions without granting expired sessions access.
- [ ] Recheck current grants, required fresh site authority, session, Entry and draft revisions on publish. Commit terms, attribution and revisions with draft consumption. Retain work on conflict, denial or outage.
- [ ] Use tombstones and remove deleted Entries from counts and reads. Provide shareable links and keep draft payloads out of URLs, shared caches and Login.

## Verification notes

Reproduce Login’s writer fixture with both site and Collection checks. Expire tokens and both sessions, change profile, then switch account and issuer in one browser. Test recovery, revoked grants, conflicting tabs and expiry while waiting for a write lock.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
