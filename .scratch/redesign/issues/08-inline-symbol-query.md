# 08: Find symbols and FSW patterns inline

**What to build:** Find a symbol or pattern and jump to the precise sign or passage match.

**Blocked by:** [07: Find words inline and return to results](07-inline-word-search.md)

**Status:** ready-for-agent

**User stories:** [Spec 16, 18, 20–21, 23–24](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 24 · Inline A `26a6da2`

## Acceptance criteria

- [ ] Expose base, optional fill and rotation, and Any, Spatial or Sequence. Offer complete FSW Query with examples, wildcards, ranges, temporal order and variance.
- [ ] Check inventory and query bounds before evaluation. Keep fields and matching positions distinct. Never join matches across sign boundaries.
- [ ] Use the shared Inline results and return behavior. Preserve options and match anchors across paging and layout changes. Distinguish malformed or broad input from no hits.

## Test requirements

Compare indexed results with individual sign scans, including base 15a, QS15auu, invalid syntax, sequence-only hits and a match late in a passage. Verify position links and both return methods.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
