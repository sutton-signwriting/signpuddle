# 03: Browse Cards and switch languages

**What to build:** Explore a Collection in Cards and change Collection or term language without losing access to the tools.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** ready-for-agent

**User stories:** [Spec 8–10, 25](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 18 · Collection `37a27c8`

## Acceptance criteria

- [ ] Show title, language, kind, place, description, count and paged real previews with accessible text fallback. Keep empty Collections useful.
- [ ] Offer readable Dictionary, Literature and Encyclopedia choices. Separate signed language, spoken term preference and UI locale. Use term tags and original order for fallback. Never invent translations.
- [ ] Keep six tools, search entry points, downloads, New Entry and settings discoverable according to eligibility. Extend Localized Destinations for validated choices and stable selection.

## Test requirements

Use browse and navigation requests with tagged and untagged terms, a passage, missing image and restricted neighbor. Check paging and independent language changes as visitor and contributor.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. The starting commit was `8e68703aeb93245dce9a41b397a6eb9261a4f051`.
- `test/browse.test.js` checks metadata, ordered and untagged originals, missing translations, deleted and foreign Entries, counts, paging, and twelve concurrent passage previews. Chromium checks real glyph images, blocked-image alternatives, keyboard focus, long labels, touch, Back, language changes and errors in English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on.
- `test/navigation.test.js` checks validated term and selection state across paging, locale changes and sign-in. `test/admin.test.js` checks contributor paging, readable choices, empty Collections, six tools, four searches, Add, Manage and revocation. `test/exports.test.js` covers download links.
