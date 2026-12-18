# 06: Organize Entries by topic and term

**What to build:** Give a writer a way to supply a topic and a reader a way to narrow and order Entries.

**Blocked by:** [03: Browse Cards and switch languages](03-browse-cards.md)

**Status:** ready-for-agent

**User stories:** [Spec 8, 12, 41–43](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 18 · Collection `37a27c8`, 20 · Split Entry `3f5d433`, 24 · Inline A `26a6da2`

## Acceptance criteria

- [ ] Carry one optional bounded topic through ordinary create, edit, draft, preview, validation and publication with normal authorization and revision checks. Existing Entries begin unclassified.
- [ ] Show available topics only from readable data. Filter before counts and paging, clear the choice and preserve it across locale and layout changes. Keep unrelated edits and imports from silently erasing it.
- [ ] Implement Featured using current ordering, plus ascending and descending displayed-term order with stable ID ties. Reset the page on filter changes.

## Test requirements

Publish a topic through writer forms, then verify browse results across pages, equal terms and languages. Reject a stale edit and prove private or withdrawn topics disappear.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
