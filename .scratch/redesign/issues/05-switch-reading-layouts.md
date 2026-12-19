# 05: Switch Cards, Reader and Columns

**What to build:** Preview an Entry from any layout, read it in full and continue at the same place.

**Blocked by:** [03: Browse Cards and switch languages](03-browse-cards.md), [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** resolved

**User stories:** [Spec 10–11, 23–25](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 18 · Collection `37a27c8`, 20 · Split Entry `3f5d433`, 24 · Inline A `26a6da2`

## Acceptance criteria

- [x] Offer all three real layouts with visible selection, paged previews and stable ordering. Reader places selection beside the list on wide screens and opens it separately on phones.
- [x] Carry the selected Entry, sort, filters, search, page and position in validated navigation state as applicable. Reuse one result presentation for browse and search. Reject foreign selections.
- [x] Open Split and return using ordinary links and browser history. Restore a meaningful anchor and enhance with scroll and focus restoration. Keep private state out of shared links.

## Test requirements

Round-trip localized destinations and follow page two through every layout and Split. Test short and overflowing passages, unavailable selections, Back and keyboard focus.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. The starting commit was `7394d5882c3825ba11d0c935fcadbeb62487dde7`.
- `test/navigation.test.js` round-trips localized browse, search and Split destinations through sign-in. It rejects duplicate options, foreign return paths, unsupported layouts and invalid positions.
- `test/browse.test.js` follows page two through Cards, Reader, Columns and Split in Chromium at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. It checks English, pt-BR and RTL Arabic, stable order, selection, long labels, short and overflowing passages, separate phone previews, wide panes, ordinary return links, clean sharing, Back, Escape, focused Entry and scroll restoration. Missing and foreign selections exercise localized recovery.
- `test/search.test.js` checks matching terms and ranking against a reference scan, authorized previews and unavailable hits. A structural search follows page two through frequency drilldown, Split and all layouts with the same options, result page, frequency page and exact match anchor. New topic filters and term ordering belong to ticket 06.
- The targeted browse, search and navigation run passed all 62 tests. After `/code-review`, `79e6663` restores exact hits, default Reader selection and localized missing Entry links. Chromium checks Escape, exact focus and scrolling inside the list. `74ee220` shares the FSW position limit with anchor validation. Both reviewers confirmed no outstanding findings.
- Final `npm run check:ticket -- 7394d5882c3825ba11d0c935fcadbeb62487dde7` passed lint, typechecking and all 454 tests with zero failures, cancellations or skips (exit 0).
