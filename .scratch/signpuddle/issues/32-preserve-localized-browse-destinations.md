# 32: Preserve localized browse destinations through sign-in

**What to build:** Let a reader change the UI language or sign in from a filtered Collection list, a page of Entries or an Entry and arrive back at the same place.

**Blocked by:** None (can start immediately)

**Status:** resolved

**Spec:** [Browse Navigation and Return Destinations Refactor](../../../docs/spec.md#browse-navigation-and-return-destinations-refactor)

## Acceptance Criteria

- [x] Deepen the browse paths module through these pages. Parse and build Localized Destinations, switch their locale and check ordinary sign-in eligibility in one place. Preserve existing search, tool, writer and import returns while their callers migrate. Keep the legacy bookmark handler and its search query interface unchanged.
- [x] Serve existing prefixed and unprefixed URLs. Honor explicit supported locales, the existing UI mapping, signed-in preference, browser languages and English fallback in their current order. Keep canonical UI Catalog prefixes, RTL behavior and sign language independent.
- [x] Use the shared URLs for browse redirects, home and country links, Collection and Entry links, sharing, preview actions, pagination, language switches and sign-in links. Carry only valid country, region, language, kind and page on the list, page on a Collection and IDs on an Entry. Omit page one. Keep unrelated request values out of generated links.
- [x] Preserve localized 422 errors for invalid filters and paging. Keep relative language switches and indistinguishable 404 responses for hidden and absent resources. Leave Entry loading, preview rendering and access decisions in their workflows.
- [x] Use the same ordinary return check at OIDC sign-in and callback and on local sign-in GET and POST. Default to the root and preserve the adapter’s locale choice for unprefixed returns. Reject unsafe targets with 400 and no redirect. Never forward a return URL to the issuer.

## Verification notes

- [x] Start `test/navigation.test.js` with synthetic round trips, exact URLs, locale switches, paging, nested query encoding and explicit versus negotiated locales. Reject invalid UUIDs, unsupported prefixes, unknown routes, absolute or network-path URLs, encoded path separators, backslashes, fragments, control characters, extra delimiters, duplicate or unknown keys and overlong targets.
- [x] Follow rendered links and ordinary forms in `test/browse.test.js`, `test/login.test.js` and `test/local.test.js`. Check redirect status and location, visible filters, locale, hidden-resource behavior and unsafe returns. Keep all existing HTTP and JavaScript-disabled Chromium suites green.

## Verification evidence

- `test/navigation.test.js` checks exact list, Collection and Entry URLs, first-page omission, round trips, nested encoding, locale replacement and explicit locale precedence. Rejection cases cover malformed paths, extra delimiters, misplaced filters, duplicate keys, control characters and overlong input.
- `test/browse.test.js` follows the filter form, locale switches, Entry and country links without JavaScript. It checks the bookmark and preview action, negotiated redirects, localized 422 responses, relative switches and identical hidden and absent responses.
- `test/login.test.js` follows rendered sign-in links through the synthetic issuer and checks 303 locations, restored filters, RTL and the absence of the return target at the issuer. An altered transaction exercises callback rejection. Existing tests cover account preference and full-length Unicode search.
- `test/local.test.js` submits the rendered password form without JavaScript, checks browser language fallback for an unprefixed return and verifies 400 responses without redirects for invalid returns on GET and POST.

`LONG_IMPORT=1 npm run check:ticket -- 9aa74cf` passed typechecking and all 350 tests with no skips.

After review, `test/browse.test.js` checks a localized 422 for a backslash in the language filter. `test/navigation.test.js` also checks that an encoded tab survives in search text and CRLF is rejected. Overlong browse examples violate filter constraints as well, so these rejection cases do not independently isolate the 2,048-character guard.

`npm run check:ticket -- 9aa74cf` passed typechecking and all 348 standard tests after the fixes, with no skips.
