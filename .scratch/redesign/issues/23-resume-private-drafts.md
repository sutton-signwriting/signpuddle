# 23: Resume private drafts after interruption

**What to build:** See save progress, resume from My drafts and choose what to do with a late or competing copy.

**Blocked by:** [22: Write, preview and publish an Entry](22-write-and-publish.md)

**Status:** resolved

**User stories:** [Spec 44–47](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 19 · In place C `7397214`, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [x] Provide empty and populated My drafts, manual save, resume and explicit version-specific discard. Show saving, saved, unsaved and failed states. Serialize autosave with the chosen submit action without extending idle time.
- [x] Preserve bounded work before a challenge. Accept a late deposit only once for its original binding. Keep drafts out of URLs, Login, persistent browser storage and logs.
- [x] Compare competing copies and allow explicit restore or discard. Recheck access, principal and revisions after reauthentication or restart. Refuse stale operations and disclose nothing to a different account.

## Test requirements

Use writer and authorization fixtures with two tabs, failed autosave, delayed logout, forged binding, changed issuer and restart. Verify exact texts and revision counts after resume, discard and cancellation.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for private draft concurrency, isolation, and conflict recovery. The starting commit was `61e5c064f515516454e77bf26c0eb55e77c3907d`.
- The first HTTP test failed because My drafts did not identify the saved revision. In `test/writer.test.js`, the list now distinguishes new work at revision 2 from a late edit, omits payloads and hides both targets after revocation. A held database lock reproduced a list response after logout. The same request now returns 401 without draft details.
- Two Chromium tabs exercise empty and populated lists, manual save, Cancel, resume, comparison of exact multiline notes, required confirmation and discard of each copy. Discarding the competing copy leaves revision 1 and its original notes intact. The localized tests check focus, keyboard, touch and overflow in English, Brazilian Portuguese and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on.
- The autosave tests hold a response while the writer types and chooses Publish, check idle time and feedback, compare revisions 1 and 2, invalidate the previous discard confirmation and restore the recovered text as revision 3. Losing a successful response stops the waiting publication. The new tab shows the server’s revision 1 while the first tab retains later typing. Browser storage contains neither note.
- The HTTP challenge, forged binding, replay, size limit, changed account and restart cases check private preservation before Login. A logout during a blocked autosave leaves the original revision and one late copy. Reusing the same subject at another issuer shows neither. The original account recovers both after restart. The authorization tests in `test/write-auth.test.js` verify expiry and stale version choices preserve the intended records.
- The focused writer and authorization suites passed all 80 tests. Review of `6341b7f` identified two ways the comparison could mislead a writer. In `1ae9b53`, version actions wait through the debounce interval and the save itself. The comparison uses the server’s normalized topic. The Fingerspeller tests in `test/translate.test.js` check that appending SignText changes only the editor and that Cancel leaves the saved passage at revision 1. The changed-issuer test now requires a successful empty list and an available editor, and both logout tests share the lock sequence.
- Re-review exposed inconsistent feedback for older drafts with an omitted Topic. The first ticket check was interrupted after 79 passing tests to fix this. In `aad6582`, the older edit test verifies both copies inherit the published topic and the editor reports the draft as saved. A transient Chromium loopback network change interrupted a focused case on initial navigation. All four focused cases passed on rerun.
- Final `/code-review` found no outstanding Standards or Spec issues. The final `npm run check:ticket -- 61e5c064f515516454e77bf26c0eb55e77c3907d` passed lint, typechecking, build and all 582 serial tests, including 47 writer tests. Zero failures, cancellations, skips or todos (exit 0). `git diff --check` passed.
