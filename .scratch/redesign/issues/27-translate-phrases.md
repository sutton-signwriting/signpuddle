# 27: Translate phrases into a passage

**What to build:** Choose dictionary matches and carry a complete translation to SignText or a new Entry.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** ready-for-agent

**User stories:** [Spec 51, 53](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 23 · Editor scope

## Acceptance criteria

- [ ] Present readable dictionaries, optional alphabet fallback, longest phrase matches, ordered alternatives and links to source Entries. Retain text and choices through corrections.
- [ ] Mark unresolved words. Validate sources and chosen alternatives again before handoff. Do not transfer incomplete results.
- [ ] Open a complete passage in SignText or append privately with Add to the existing new Entry form. Preserve existing work and require explicit save or publication.

## Test requirements

Follow translation forms with homonyms, overlapping phrases, fallback, missing words and source or destination revocation. Compare FSW order and prove the draft and publication stay unchanged until explicit submission.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
