# 07: Find words inline and return to results

**What to build:** Search a Collection by word or phrase and reopen the same results after reading a Split Entry.

**Blocked by:** [05: Switch Cards, Reader and Columns](05-switch-reading-layouts.md), [06: Organize Entries by topic and term](06-topics-and-sort.md)

**Status:** ready-for-agent

**User stories:** [Spec 10, 12, 16–17, 21, 24](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 18 · Collection `37a27c8`, 24 · Inline A `26a6da2`

## Acceptance criteria

- [ ] Place Inline A mode controls above results. Keep working routes for every mode while migrating. Use shareable GET forms, literal exact, prefix and contains matching, normalized case folding and existing rank.
- [ ] Compose topic, ordering, term language and the three layouts with distinct matching Entries before pagination. Keep options and selected page across layout switches, locale, Back to results and browser Back.
- [ ] Preserve correctable input beside invalid or excessive search hints. For valid zero hits offer Edit search and Browse all entries. Keep navigation bounded without truncating a valid Unicode term.

## Test requirements

Compare request results to a reference scan for accents, literal wildcards and repeated terms. Follow a prefix search to page two and back in each layout. Test invalid, empty, timed-out and hidden cases separately.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
