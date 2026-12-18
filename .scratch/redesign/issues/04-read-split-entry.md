# 04: Read and share a Split Entry

**What to build:** Open an ordinary or imported Entry and read the writing alongside its meaning.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** ready-for-agent

**User stories:** [Spec 25–27, 57](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] Use Split with a plain white sign surface, no decoration or redundant label, beside terms, description and credit. Stack on phones. Support sign only, passage only and both, with columns read down then right.
- [ ] Expose languages, notes, source, dates, attribution, enlargement, image viewing, video controls, downloads and field-specific tools. Retain existing authorized actions and previews.
- [ ] Share a clean canonical link. Preserve position anchors and a way back to the Collection. Exclude account linking controls and internal identity data.

## Test requirements

Exercise browse and media requests for both kinds, failed rendering, hidden and deleted Entries. Verify share links, reading order in Arabic, video seeking and safe attribution.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
