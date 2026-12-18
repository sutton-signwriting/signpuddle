# 10: Drill into symbol frequency and back

**What to build:** Explore frequencies within any filtered search and return to the originating page.

**Blocked by:** [08: Find symbols and FSW patterns inline](08-inline-symbol-query.md), [09: Build and match a sign inline](09-inline-sign-search.md)

**Status:** ready-for-agent

**User stories:** [Spec 22–24](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 24 · Inline A `26a6da2`

## Acceptance criteria

- [ ] Count occurrences and distinct Entries before paging, separating sequence and spatial use and excluding separators. Offer group, base and full symbol views.
- [ ] Drill through group, base, fill and rotation with counts, breadcrumbs, removable constraints, clear and matching position links. Keep the originating page independent of drilldown paging.
- [ ] Retain mode options and layout from results through Split and back. Reapply visibility and handle invalid focus or an emptied selection.

## Test requirements

Check worked counts with repeated symbols in both fields and several pages. Narrow, change layout, open a position, return, remove and clear. Compare after revocation and deletion.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
