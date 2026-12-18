# 50: Search Saved and Mine across layouts

**What to build:** Narrow a personal list with any Inline search and return from Split without losing the chosen list.

**Blocked by:** [10: Drill into symbol frequency and back](10-explore-frequency.md), [15: Keep bookmarks for this visit](15-visit-bookmarks.md), [16: Save Entries to an account](16-account-saves.md), [30: Edit owned Entries with View and find Mine](30-owner-edit-and-mine.md)

**Status:** ready-for-agent

**User stories:** [Spec 10, 12–16, 22–24](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 18 · Collection `37a27c8`, 20 · Split Entry `3f5d433`, 24 · Inline A `26a6da2`

## Acceptance criteria

- [ ] Compose the active visit or account Saved list, or signed-in Mine, with topics, languages and search before ranking, frequency totals and paging. Keep personal responses private.
- [ ] Preserve the chosen list, layout, matching position and both page numbers across Split, frequency, language switches and both Back paths. Revalidate on each read. Shared Entry URLs carry no list or owner data.
- [ ] Handle removing the last result, changing owner, account switching, revocation and deletion without revealing another person’s selection. Keep the visitor list separate when signing in. Preserve the visit context as such on return, without silently migrating bookmarks to account Saved.

## Test requirements

Use request scans with disjoint owners and overlapping bookmarks. Exercise every search mode, frequency, pages, layouts, browser history, removal and restricted results. Verify totals and clean sharing after an account switch.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
