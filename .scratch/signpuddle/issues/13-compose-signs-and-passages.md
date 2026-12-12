# 13: Compose signs and passages with SignMaker and SignText

**Goal:** Let writers build a sign visually, reuse it in a passage and return the selected result to their draft or search.

**Blocked by:** [11: Search by symbol, sign and FSW query](11-search-symbols-signs-and-queries.md)

**Status:** open

**Model tier recommendation:** default

**Spec:** [Tools](../../../docs/spec.md#tools)

## Acceptance Criteria

- [ ] Enhance the existing textarea and preview forms with the modern TypeScript SignMaker and `sgnw-components`. Self-host assets and validate any embedded frame messages.
- [ ] Support symbol placement, fill, rotation and sequence editing. Offer accept and cancel, plus transfer to sign search.
- [ ] Let SignText insert, edit, reorder and remove signs, lanes and punctuation, opening one sign at a time in SignMaker.
- [ ] Validate returned FSW on the server, preserve drafts through reauthentication and require explicit publication. Keep equivalent plain FSW workflows.

## Verification notes

Use a JS browser for compose, cancel, accept, reorder, draft resume and search. Repeat through HTML forms and compare saved FSW. Reject forged messages and invalid editor payloads.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
