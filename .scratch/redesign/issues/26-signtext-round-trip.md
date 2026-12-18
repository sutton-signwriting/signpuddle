# 26: Return a SignText passage safely

**What to build:** Edit a passage, including a nested sign, and decide which changes return.

**Blocked by:** [25: Return a SignMaker edit to its caller](25-signmaker-round-trip.md)

**Status:** ready-for-agent

**User stories:** [Spec 31, 49–50](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 23 · Editor scope

## Acceptance criteria

- [ ] Restyle standalone and Entry-seeded SignText forms, writer and Entry launches, private preview and ColumnMaker handoff. Keep plain FSW correction and the current workspace.
- [ ] Preserve sign reuse, nested SignMaker, lane and punctuation editing, order, insertion and removal. Cancel a nested sign independently or discard the entire passage after accepting a sign.
- [ ] Validate Accept into the original field only. Handle an emptied optional passage, focus return, asset failure and lost access without publishing.

## Test requirements

Use passage and writer tests to compare exact tokens before and after both cancel levels, reorder, accept and remove. Verify print handoff, no unexpected save and private recovery after revocation.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
