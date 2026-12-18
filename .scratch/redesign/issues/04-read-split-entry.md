# 04: Read and share a Split Entry

**What to build:** Open an ordinary or imported Entry and read the writing alongside its meaning.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** resolved

**User stories:** [Spec 25–27, 57](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] Use Split with a plain white sign surface, no decoration or redundant label, beside terms, description and credit. Stack on phones. Support sign only, passage only and both, with columns read down then right.
- [x] Expose languages, notes, source, dates, attribution, enlargement, image viewing, video controls, downloads and field-specific tools. Retain existing authorized actions and previews.
- [x] Share a clean canonical link. Preserve position anchors and a way back to the Collection. Exclude account linking controls and internal identity data.

## Test requirements

Exercise browse and media requests for both kinds, failed rendering, hidden and deleted Entries. Verify share links, reading order in Arabic, video seeking and safe attribution.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The session log reports Codex model `gpt-6.3-astra`. The starting commit was `29e1534c686db05ec6311368f8d60b804042c809`.
- `test/browse.test.js` covers ordinary and imported Entries, field-specific tools, ordered terms, languages, escaped credit, private identifiers, dates, previews, hidden and deleted Entries, SVG and PNG, and text recovery after failed rendering. Chromium checks Split positioning, zoom, Escape and focus return, canonical sharing, Back and position anchors in English, pt-BR and Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. A wide Arabic passage checks downward then rightward columns.
- `test/media.test.js` checks image links, attachment actions, named video controls, private byte ranges, public nginx seeking and revoked access. The targeted browse and media run passed 51 tests.
- Review fixes share the ordered term query with Cards. Chromium checks both field downloads, language tags, first and last enlarged columns in Arabic, and localized image fallback with accessible FSW. `test/writer.test.js` verifies published term order and credit in a separate anonymous browser context.
- The initial full run used a template changed during review with an older compiled catalog. A fresh build passed the affected import and writer checks. The Arabic failure test now selects the visible textbox by its accessible name so it also works with the editor loaded.
- Final `npm run check:ticket -- 29e1534c686db05ec6311368f8d60b804042c809` passed lint, typechecking and all 450 tests with zero failures or skips (exit 0). Both `/code-review` reviewers confirmed no outstanding implementation findings after the fixes in `9f0883e`.
