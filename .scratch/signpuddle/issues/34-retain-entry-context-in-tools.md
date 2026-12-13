# 34: Retain Entry context in localized tools

**What to build:** Let a reader or writer open a tool, change language or sign in and keep the selected Entry where the tool supports it. Keep translation and preview input private during handoff.

**Blocked by:** [32: Preserve localized browse destinations through sign-in](32-preserve-localized-browse-destinations.md)

**Status:** resolved

**Spec:** [Browse Navigation and Return Destinations Refactor](../../../docs/spec.md#browse-navigation-and-return-destinations-refactor)

## Acceptance Criteria

- [x] Represent SignMaker, SignText, Customize, ColumnMaker, Translate and Fingerspeller in the destination model. Replace `isTool`, `isEntryTool`, `isDisplayTool` and `isTranslationTool` with that single source of tool recognition, including writer transfer validation. Unknown tools stay unavailable.
- [x] Use shared destinations for Collection and Entry tool links, tool forms, source links, display and translation handoffs, locale switches and sign-in returns. Map a sign to Customize and a passage to ColumnMaker. Support all six tools without an Entry.
- [x] Preserve one valid `?entry=` UUID for SignMaker, SignText, Customize and ColumnMaker. Never carry it into Translate or Fingerspeller. Reject malformed, repeated, extra or misplaced parameters on tool return paths. Preserve the existing response for missing, inaccessible or unsuitable source Entries.
- [x] Keep POST input out of URLs. A translated passage still reaches SignText or the new Entry draft through the intended form. Leave source authorization, preview validation and rendering, translation, print layout and SVG/PNG generation with the workflows.

## Verification notes

- [x] Extend `test/navigation.test.js` with all six routes, locale switches and both adapters’ ordinary sign-in eligibility. Cover valid and absent Entry context, unknown tools, invalid UUIDs, duplicate keys and attempts to inject another destination.
- [x] Follow tool links and forms in `test/browse.test.js`, `test/print.test.js` and `test/translate.test.js`. Check the selected source, display output, SignText and draft handoffs, and revoked access. Keep all existing HTTP and JavaScript-disabled Chromium suites green and retain progressive editor coverage with JavaScript enabled.

## Verification evidence

- `test/navigation.test.js` checks all six tool URLs with and without an Entry, locale switches and the shared ordinary return parser used by both adapters. Unknown tools, unprefixed returns, malformed UUIDs, repeated keys, unrelated input and injected destinations are rejected.
- `test/login.test.js` follows the rendered SignMaker link through OIDC and checks the restored sign. `test/local.test.js` checks the local password form, rejection of misplaced Entry context and the exact ColumnMaker redirect.
- `test/browse.test.js` opens both editors from an Entry without JavaScript, changes locale, checks the source link and FSW, then previews an edit and follows each display form. The output uses the edited value and the destination has no query.
- `test/print.test.js` checks the selected passage, removal of unrelated query data on submission, printed pages, styled SVG and PNG output.
- `test/translate.test.js` checks source links, private SignText preview, locale and sign-in links, draft transfers, rejected tool names, inaccessible and unsuitable sources, and revoked grants. Chromium covers translation and draft workflows with JavaScript off and on.

`npm run check:ticket -- 3dead4e` passed typechecking and all 363 tests with no skips.

After review, the Collection link and translation handoff share the new Entry destination. `test/navigation.test.js` checks its exact localized URL and rejects private text on returns. The existing Chromium checks follow the shared tool links and submit draft transfers. The final `npm run check:ticket -- 3dead4e` passed typechecking and all 364 tests with no skips.
