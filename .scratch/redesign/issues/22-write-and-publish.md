# 22: Write, preview and publish an Entry

**What to build:** Create or revise an Entry through an ordinary Orbit form and see the published result in Split.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** ready-for-agent

**User stories:** [Spec 41–44](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [ ] Render New Entry and Edit with ordered escaped terms, sign, passage, description, notes, source and attribution. Keep language tags, plain FSW and optional visual launches. Preserve entered values and chosen action on error.
- [ ] Distinguish preview, manual draft save, cancel and publish. Require at least one valid sign or passage on publication. Preview and cancel cannot publish.
- [ ] Recheck Add or Edit, required Site Grants, session, policy, draft and Entry revisions through Collection Write Authorization. Commit exactly one revision with terms, search, audit and eligible activity. Consume only the intended draft.

## Test requirements

Exercise writer forms for both kinds and combined fields, multiline terms, invalid FSW, denied edits and a stale publish. Read back Split, search results, remaining draft and creation-only Activity Telemetry.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
