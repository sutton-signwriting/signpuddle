# 13: Compose signs and passages with SignMaker and SignText

**Goal:** Let writers build a sign visually, reuse it in a passage and return the selected result to their draft or search.

**Blocked by:** [11: Search by symbol, sign and FSW query](11-search-symbols-signs-and-queries.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default profile)

**Model tier recommendation:** default

**Spec:** [Tools](../../../docs/spec.md#tools)

## Acceptance Criteria

- [x] Enhance the existing textarea and preview forms with the modern TypeScript SignMaker and `sgnw-components`. Self-host assets and validate any embedded frame messages.
- [x] Support symbol placement, fill, rotation and sequence editing. Offer accept and cancel, plus transfer to sign search.
- [x] Let SignText insert, edit, reorder and remove signs, lanes and punctuation, opening one sign at a time in SignMaker.
- [x] Validate returned FSW on the server, preserve drafts through reauthentication and require explicit publication. Keep equivalent plain FSW workflows.

## Verification notes

Use a JS browser for compose, cancel, accept, reorder, draft resume and search. Repeat through HTML forms and compare saved FSW. Reject forged messages and invalid editor payloads.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck` and all 128 tests in `npm test` passed on Node 22 with disposable PostgreSQL 17. Focused runs included `node --test test/writer.test.js test/search.test.js`.
- Chromium dragged a symbol onto the grid, changed variants and sequence, canceled and accepted edits, and transferred a sign to Portuguese search. An unsolicited window message had no effect. SignMaker uses self-hosted web components directly without an iframe or message listener.
- SignText reused a sign, reordered punctuation, changed a lane, removed the final sign, and restored an accepted passage after sign-in. HTML-only and enhanced forms published the same synthetic passage. Invalid payloads returned 422 and inaccessible tools returned 404.
- Verification was local. Live staging and partner sign-in remain deployment checks.

## Standards

Review identified three standards issues and four opportunities to simplify the code. Preview requests have a separate budget from search. The palette reads localized accessibility labels and explicit SWU previews return editable FSW. The editor selection, error handling, Collection URL and test controls now share common logic.

## Spec

Review found three issues. Validation now works independently of Collection access so a late Accept reaches the private draft recovery binding. Moving a symbol back into range restores the correct signbox. Search transfer uses POST and fills the search form without putting draft FSW in the URL. Browser regressions cover all three.
