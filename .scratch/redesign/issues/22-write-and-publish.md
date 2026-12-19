# 22: Write, preview and publish an Entry

**What to build:** Create or revise an Entry through an ordinary Orbit form and see the published result in Split.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** resolved

**User stories:** [Spec 41–44](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [x] Render New Entry and Edit with ordered escaped terms, sign, passage, description, notes, source and attribution. Keep language tags, plain FSW and optional visual launches. Preserve entered values and chosen action on error.
- [x] Distinguish preview, manual draft save, cancel and publish. Require at least one valid sign or passage on publication. Preview and cancel cannot publish.
- [x] Recheck Add or Edit, required Site Grants, session, policy, draft and Entry revisions through Collection Write Authorization. Commit exactly one revision with terms, search, audit and eligible activity. Consume only the intended draft.

## Test requirements

Exercise writer forms for both kinds and combined fields, multiline terms, invalid FSW, denied edits and a stale publish. Read back Split, search results, remaining draft and creation-only Activity Telemetry.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for Entry authoring, authorization, and publication checks. The starting commit was `4b8df969d76214278d4444bf9ebbc91f4f77b1e0`.
- The first HTTP assertion failed because a missing sign and passage produced only generic feedback. In `test/writer.test.js`, Publish now returns 422 with a correction and retains the notes privately. The ordinary form checks also cover invalid FSW, manual saves of unfinished work, topic errors, length limits after browser line-ending conversion and plain FSW with optional SignMaker and SignText launches.
- The preview and published Split share ordered terms, language labels, description, notes, source and attribution. Chromium checks escaped multiline terms, literal backslashes, tagged spellings and both writing fields together. Preview leaves the shared Entry and draft count unchanged. Cancel returns to the unchanged Entry or Collection.
- The two-writer HTTP test checks creation and revision by different principals, a replay, denied Edit and a stale Publish. Split and word and FSW search show only the latest publication. The audit actors, creator, editor, Entry and Collection revisions, remaining draft and single eligible creation event are checked directly. The synthetic telemetry receiver verifies creation geography and excludes edits and passage-only creation.
- The writer and Collection Write Authorization suites exercise revoked access, fresh Add and Edit Site Grants, changed policy, expiry behind locks and concurrent draft and Entry revisions. They verify denied writes leave the authorized publication and intended private work intact.
- Playwright Chromium runs with JavaScript off and on in English, Brazilian Portuguese and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900. The Dictionary and Literature flows check keyboard focus, localized errors, the attempted action, touch, long text, LTR notation, preview, publication, Edit, Cancel, Back and horizontal overflow.
- Review of `8840071` found that changing language could lose unsaved work and that escaped terms could grow beyond the Edit limit. In `08e96b1`, localized form submissions preserve corrections and preview without repeating a write. The writer and import validator share the escaped length check. Regression tests exercise language changes after rejected and successful previews, a corrected Publish, overlong terms, trailing backslashes and Save draft feedback. Validation now supplies the error reason, and the browser examples use named labels.
- Re-review caught an unchanged saved draft shown as unsaved after a language change. I stopped the first ticket check after 47 passing tests to address it. In `c869bd6`, the status compares displayed fields with the saved draft. Chromium confirms an unchanged draft stays marked saved across languages and Preview, while changed notes remain unsaved and leave the original private draft intact. Final Standards and Spec reviews found no outstanding issues.
- Final `npm run check:ticket -- 4b8df969d76214278d4444bf9ebbc91f4f77b1e0` passed lint, typechecking, build and all 575 serial tests, including 40 writer tests. Zero failures, cancellations, skips or todos (exit 0). `git diff --check` passed.
