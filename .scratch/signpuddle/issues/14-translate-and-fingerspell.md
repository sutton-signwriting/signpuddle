# 14: Translate phrases and fingerspell unknown words

**Goal:** Let writers turn spoken text into an editable SignText passage using a readable dictionary and alphabet.

**Blocked by:** [13: Compose signs and passages with SignMaker and SignText](13-compose-signs-and-passages.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default profile)

**Model tier recommendation:** default

**Spec:** [Tools](../../../docs/spec.md#tools)

## Acceptance Criteria

- [x] Match normalized terms longest phrase first. Present alternatives in deterministic order and mark unresolved words for correction.
- [x] Let a Collection admin designate alphabet character-to-Entry mappings. Select an alphabet from authorized mappings, preserve order and spacing, offer variants and flag unmapped characters. Allow replacement of an unresolved word.
- [x] Transfer the chosen sequence to SignText without publishing. Recheck visibility of source Entries and write access to the target separately. Provide ordinary forms for each step.

## Verification notes

Translate overlapping phrases, a homonym and an unknown word. Fingerspell mixed characters, change a choice and round-trip to a draft. Test a withdrawn source and inaccessible alphabet with JS on and off.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

### Automated regression coverage

- `npm run typecheck` passed. `npm test` passed all 143 tests with no skips, including 15 new Chromium tests in `test/translate.test.js` using synthetic data, Node 22 and disposable PostgreSQL 17.
- With JavaScript off and on, Translate matched the longest normalized phrase across repeated whitespace and preserved a later homonym selection when spelling an unresolved word. Fingerspeller preserved preview spacing, flagged unmapped punctuation and opened the selected variants in anonymous SignText preview.
- In both modes, writers edited and reloaded a translated draft and appended to an existing draft without publishing. Transfer rejected a withdrawn choice (409), an archived alphabet (404) and revoked destination write access with a readable source (403).
- Without JavaScript, Collection admins created, replaced and removed ordered mappings. Settings hid withdrawn and signless Entries and rejected attempts to map them. A manager could not submit a previously opened admin form.

### Original implementation checks

- TypeScript, the focused admin suite and all 128 existing tests passed locally with Node 22 and disposable PostgreSQL 17.
- Manual Chromium checks used synthetic Entries. A two-word phrase took precedence over its first word, a homonym offered ordered alternatives and selecting an alphabet replaced the unresolved word. Fingerspeller preserved repeated spaces in the input and flagged unmapped punctuation. SignText uses canonical single separators.
- With JavaScript off and on, the selected passage survived draft save and reload. Withdrawing a chosen Entry prevented transfer, and archiving the source alphabet returned the missing Collection page. Anonymous SignText preview rendered the selected signs without write access.
- Ran `npm run typecheck`, `node --test test/admin.test.js test/writer.test.js` after building, and `npm test`. All 41 focused tests passed. Staging, live Login and production database grants remain deployment checks.

## Standards

Review found three documentation or access issues and two simplifications. Both authenticated setups now include mapping privileges. Settings hide inactive signs. Verification commands and remaining live checks are recorded above. Tool validation now shares one allowlist and the normalization helper has a descriptive name.

## Spec

Review found three issues. Sign previews now keep input spacing, phrase matching handles repeated whitespace on both sides, and expanding one unknown word preserves later homonym choices. Chromium confirmed these fixes with JavaScript on and off. A separate manual check denied transfer after destination write access was revoked while the alphabet remained readable.
