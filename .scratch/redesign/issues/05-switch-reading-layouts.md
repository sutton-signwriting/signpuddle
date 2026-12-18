# 05: Switch Cards, Reader and Columns

**What to build:** Preview an Entry from any layout, read it in full and continue at the same place.

**Blocked by:** [03: Browse Cards and switch languages](03-browse-cards.md), [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** ready-for-agent

**User stories:** [Spec 10–11, 23–25](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 18 · Collection `37a27c8`, 20 · Split Entry `3f5d433`, 24 · Inline A `26a6da2`

## Acceptance criteria

- [ ] Offer all three real layouts with visible selection, paged previews and stable ordering. Reader places selection beside the list on wide screens and opens it separately on phones.
- [ ] Carry the selected Entry, sort, filters, search, page and position in validated navigation state as applicable. Reuse one result presentation for browse and search. Reject foreign selections.
- [ ] Open Split and return using ordinary links and browser history. Restore a meaningful anchor and enhance with scroll and focus restoration. Keep private state out of shared links.

## Test requirements

Round-trip localized destinations and follow page two through every layout and Split. Test short and overflowing passages, unavailable selections, Back and keyboard focus.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
