# 28: Fingerspell with a chosen alphabet

**What to build:** Use the same result and handoff controls for an alphabet-based spelling.

**Blocked by:** [27: Translate phrases into a passage](27-translate-phrases.md)

**Status:** ready-for-agent

**User stories:** [Spec 52–53](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 23 · Editor scope

## Acceptance criteria

- [ ] Require a readable alphabet and show mapped characters, source links, ordered variants, preserved spaces and unmapped characters.
- [ ] Allow changes to alternatives without losing input. Check selected mappings again and explain missing, removed or invalid choices.
- [ ] Use the complete-result handoff from Translate for SignText or an authorized new Entry. Preserve existing draft text without saving it. Keep source and destination access checks authoritative on each request.

## Test requirements

Exercise repetitions, Unicode, gaps, reversed alternative preference, a mapping change and revoked access. Compare resulting passage and whitespace and inspect the unchanged stored draft.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
