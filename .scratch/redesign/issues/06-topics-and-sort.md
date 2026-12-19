# 06: Organize Entries by topic and term

**What to build:** Give a writer a way to supply a topic and a reader a way to narrow and order Entries.

**Blocked by:** [03: Browse Cards and switch languages](03-browse-cards.md)

**Status:** resolved

**User stories:** [Spec 8, 12, 41–43](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 18 · Collection `37a27c8`, 20 · Split Entry `3f5d433`, 24 · Inline A `26a6da2`

## Acceptance criteria

- [x] Carry one optional bounded topic through ordinary create, edit, draft, preview, validation and publication with normal authorization and revision checks. Existing Entries begin unclassified.
- [x] Show available topics only from readable data. Filter before counts and paging, clear the choice and preserve it across locale and layout changes. Keep unrelated edits and imports from silently erasing it.
- [x] Implement Featured using current ordering, plus ascending and descending displayed-term order with stable ID ties. Reset the page on filter changes.

## Test requirements

Publish a topic through writer forms, then verify browse results across pages, equal terms and languages. Reject a stale edit and prove private or withdrawn topics disappear.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. Used `-p astra` per the execution profile for schema, query and sorting design and migration work. The starting commit was `f896f4b45cdbfc1bb5905ff9eadab2f561040efd`.
- Migration 021 leaves existing Entries unclassified. The ordinary form accepts one trimmed, single-line topic up to 100 UTF-16 code units. A blank submission clears it. Omission preserves it. `test/writer.test.js` checks drafts, preview, validation, publication, Split, public and signed-in browsing, stale edits, explicit clearing and revoked private access. `test/web-import.test.js` verifies that a CSV update retains the topic.
- `test/browse.test.js` checks readable choices, withdrawn topics, counts, paging, selection and Featured order. Worked A–Z and Z–A examples cover tagged terms, fallback, accents, equal terms spanning two pages and Entries without terms. Both directions keep equal terms in ascending ID order and place Entries without terms last. `test/navigation.test.js` checks localized links, Split and sign-in with encoded topics and rejects malformed or repeated options.
- The initial targeted run passed 115 tests. After `/code-review`, `96c70b3` preserves the form when pasted line separators invalidate a topic and allows corrected autosaves. It also consolidates sort rules and repeated test setup. Chromium exercises writer correction and publication, filtering, ordering, clearing, Back, keyboard focus, touch and overflow in English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on.
- The first ticket check exposed an old Collection query call in the admin access test. `318a4d9` supplies the page options and locale without changing its access assertions. Both the standards and spec reviewers confirmed no outstanding findings.
- Final `npm run check:ticket -- f896f4b45cdbfc1bb5905ff9eadab2f561040efd` passed lint, typechecking and all 462 tests with zero failures, cancellations or skips (exit 0).
