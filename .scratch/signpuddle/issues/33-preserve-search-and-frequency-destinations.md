# 33: Preserve search and frequency destinations

**What to build:** Let a reader page through search results, drill into a symbol, change language or sign in and still get back to the original results page.

**Blocked by:** [32: Preserve localized browse destinations through sign-in](32-preserve-localized-browse-destinations.md)

**Status:** resolved

**Spec:** [Browse Navigation and Return Destinations Refactor](../../../docs/spec.md#browse-navigation-and-return-destinations-refactor)

## Acceptance Criteria

- [x] Use the shared destination contract for search mode links, sign-search form actions, redirects, pagination, result and position links, locale switches and both adapters’ sign-in returns. Keep position anchors on result links only. Preserve unprefixed search visits and empty search forms.
- [x] Round-trip original Unicode word text and exact, prefix or contains mode. Retain symbol fill, rotation and part, exact or structural sign mode with sequence, variants and locations, and complete FSW queries. Preserve the accepted length bounds after percent encoding and nesting in a sign-in URL.
- [x] Keep the frequency view, spatial or sequence focus, current page and original `returnPage` distinct. Follow group → base → fill → rotation, breadcrumbs, remove and clear. Back to results restores the starting search and page.
- [x] Build links only from applicable validated parameters. Reject malformed, duplicate or unexpected return values without reflecting them. Keep invalid search and frequency submissions distinct from empty results and hidden Collections.
- [x] Reuse the search workflows’ term, sign and focus validation. Leave normalization for matching, FSW interpretation, execution, visibility, counts and result rendering in those workflows. Preserve the search query interface used by Legacy Redirects without editing the bookmark handler.

## Verification notes

- [x] Extend `test/navigation.test.js` with canonical URLs and locale and sign-in round trips for all four search types and frequency drilldown. Include 256 repetitions of `木` in contains mode on page two, reserved characters as literal text, an over-limit term, invalid mode options and malformed focus or return page.
- [x] Follow links and forms in `test/search.test.js`, `test/login.test.js` and `test/local.test.js`. Check the final URL, visible input, selected options and restored page. Retain `test/bookmarks.test.js` coverage. Keep all existing HTTP and JavaScript-disabled Chromium suites green.

## Verification evidence

- `test/navigation.test.js` checks canonical empty forms and all four search types through locale changes and nested sign-in returns. It checks original Unicode, literal punctuation, the 256-unit boundary, invalid options, malformed encoding, duplicate keys and invalid focus or page values. Spatial and sequence drilldowns check page three, breadcrumbs, removal, clearing and return to page two.
- `test/search.test.js` checks negotiated redirects, word and sign forms, position anchors, structural options after a language change, pagination, frequency counts and Back to results. HTTP assertions distinguish invalid submissions, empty matches and hidden Collections.
- `test/login.test.js` follows OIDC sign-in from a symbol drilldown, checks all selected options and returns to page two. Invalid search returns produce 400 without redirects or reflected text.
- `test/local.test.js` submits the local password form with a 256-character Unicode term and sequence focus, verifies the visible word and contains mode and follows Back to results from frequency page three to results page two.
- `test/writer.test.js` checks SignMaker handoff to the sign search form. `test/bookmarks.test.js` exercises the unchanged Legacy Redirect handler.

`npm run check:ticket -- d4a7ca6` passed typechecking and all 357 tests with no skips.

After review, `test/bookmarks.test.js` and `test/login.test.js` verify that U+0085 remains valid for ordinary word matching and Legacy Redirects while sign-in excludes it from returns. `test/navigation.test.js` checks that exact sign links omit structural flags and reject them on sign-in returns.

The final `npm run check:ticket -- d4a7ca6` passed typechecking and all 358 tests with no skips.
