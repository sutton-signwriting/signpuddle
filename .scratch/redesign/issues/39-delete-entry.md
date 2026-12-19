# 39: Confirm deletion against the current Entry

**What to build:** Let a manager remove only the revision they explicitly reviewed.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** resolved

**User stories:** [Spec 56](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [x] Show the named Entry and Collection, consequences, cancel and explicit confirmation to Manage or higher. Require recent sign-in, then return to review without deleting.
- [x] Recheck session, policy, applicable authority and locked revision before withdrawal. On a newer publication block deletion and link to the current readable Entry for another review.
- [x] Withdraw public media and stale exports before committing the tombstone. Keep deleted work out of lists, search, downloads and personal results.

## Test requirements

Exercise writer and media forms for success, cancellation, step-up, competing publication and lost authority behind a lock. Assert no premature withdrawal, failed storage rollback and absence from subsequent reads.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for manager-authorized deletion, step-up sign-in, locked revision checks, and atomic media/export withdrawal. Starting commit `70946e04539cd69a906e897417e25473613151cb`.
- The first failing Chromium assertion in `test/writer.test.js` found no visible revision on the deletion page. The review now shows the Collection, Entry number and terms, both writing fields, description, notes and consequences. The test checks that OIDC step-up returns to an unchecked review with the Entry intact. `test/local.test.js` checks the local password flow.
- The writer suite submits a competing publication, checks 409 and follows the current Entry link. It covers rejected origins, CSRF, missing confirmation, changed targets, altered revisions, a later sign-in and policy changes. It checks regional Manage, demotion behind a Collection lock, 403 and hidden 404 responses, no disclosure, no audit and no premature withdrawal. Fresh reads exclude deleted work from browse, word and symbol search, Saved, Mine and My drafts.
- Chromium runs the ordinary form in English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. It checks long terms, language links, touch cancellation, Back, keyboard confirmation, focused conflict and completion messages, and overflow. HTTP requests check notice isolation across sessions, Collections, demotion and HEAD. `test/nexus-nginx.test.js` checks proxy forwarding.
- `test/media.test.js` checks 413 recovery and nginx image and CSV bytes after a stale submission, a storage failure and a failed audit. During successful withdrawal both URLs return 404 while a separate connection still sees the public Entry. The rebuilt download omits the Entry. Private deletion revokes prepared downloads and attachment access. `test/exports.test.js` checks the rebuilt public JSON.
- `test/write-auth.test.js` checks the locked Entry, recent authentication, audit and content revision. `test/static-exports.test.js` checks expiry behind export and disk locks, missing and superseded pointers, failure to restore one attachment, interrupted rollback, successful reconciliation, and preservation of a successor generation.
- The initial five-suite run passed 238 tests (exit 0). The first `/code-review` of `8d9a253` identified missing proof for 413 recovery and notice isolation, duplicated guards and fixtures, an editable revision without proof of review, an export row wait after the session check, and two ways to lose a committed download during rollback.
- Regression tests reproduced a 303 after changing the target, withdrawal on expired sign-in, and loss of the committed export after pointer drift or an interrupted restore. `6a32773` binds review to the actor, session, authorization revision, Collection policy, Entry and revision. It locks the export row before rechecking, keeps PostgreSQL’s selected generation in private storage and restores downloads independently of attachments. All 22 focused tests passed (exit 0). `435052e` shares the deletion form reader with the export suite. Cumulative review through that commit reported zero outstanding Standards findings and zero outstanding Spec findings.
- The first full check timed out waiting for the pt-BR account save button after touch removal in Reader. I stopped that run between files. All six tests in `test/account-saves.test.js` passed in isolation without changes (exit 0).
- `npm run check:ticket -- 70946e04539cd69a906e897417e25473613151cb` on `435052e` passed lint, typechecking, build and all 737 serial tests (exit 0). No failures, cancellations, skips or todos. `git diff --check` passed.
- Node emitted experimental SQLite and MockTimers warnings. One `Session cleanup unavailable` message appeared between passing Translate tests. Both adjacent cases passed again in isolation without the warning (exit 0).
- Checks used synthetic data and isolated services. Deployment still needs the updated app and regenerated nginx configuration for completion feedback, with `nginx -t` before reload. Keep `export-withdrawn/` private and on the same filesystem as the public generation directory. No deployment was performed.
