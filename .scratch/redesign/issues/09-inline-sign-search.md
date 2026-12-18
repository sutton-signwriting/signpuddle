# 09: Build and match a sign inline

**What to build:** Paste or compose a sign above results and decide which differences matter.

**Blocked by:** [07: Find words inline and return to results](07-inline-word-search.md)

**Status:** ready-for-agent

**User stories:** [Spec 16, 19, 21, 23–24, 49](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 23 · Editor scope, 24 · Inline A `26a6da2`

## Acceptance criteria

- [ ] Provide plain FSW and the existing SignMaker launch. Cancel preserves text, Accept updates only the search field and an explicit search submits it.
- [ ] Offer Exact and Structural with Sequence, Variants and Locations. Validate the full sign and keep existing bounded structural semantics, including sequence separators.
- [ ] Restore applicable options, match positions, language, layout and page after opening Split. Offer correction, narrowing or the empty-result actions as appropriate.

## Test requirements

Run sign search fixtures differing only by sequence, location or variant. Verify exact versus structural pages, invalid and expensive input, SignMaker round trips and browser Back.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
