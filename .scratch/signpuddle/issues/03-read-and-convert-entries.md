# 03: Read Entries and convert SignWriting at explicit boundaries

**Goal:** Show a bookmarked Entry with valid signs, readable metadata and an explicit SWU conversion option.

**Blocked by:** [02: Browse public Collections by flag and language](02-browse-localized-collections.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default)

**Model tier recommendation:** default

**Spec:** [FSW boundary](../../../docs/spec.md#fsw-boundary)

## Acceptance Criteria

- [x] Store Entries, ordered terms and legacy IDs with Collection-scoped uniqueness, attribution, revisions and timestamps. List visible Entries with counts and stable links.
- [x] Use `@sutton-signwriting/core` to validate a complete sign and passage, preserving sequence, positions, lanes and punctuation. Reject mixed, trailing or invalid data. Store only canonical FSW in Entry fields.
- [x] Offer a no-JS preview form with explicit FSW or SWU input and a copy-as-SWU control. Render bounded SVG and PNG using `@sutton-signwriting/font-db` with a text fallback.
- [x] Show terms, text, source, detail and safe attribution. Check the parent Collection on detail, preview-by-ID and image requests.

## Verification notes

Round-trip synthetic signs and multi-sign passages through SWU and compare canonical FSW. Test duplicate sid across Collections, malformed trailing input, rendering limits and a hidden parent in an HTTP browser.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck`, focused `node --test test/browse.test.js test/signwriting.test.js` after building, and `npm test` passed. The full suite ran 16 tests.
- Synthetic FSW and SWU round trips preserved sequences, coordinates, lanes and punctuation. Invalid input and missing ISWA variants failed. PostgreSQL 17 enforced canonical storage and Collection-scoped legacy IDs including tombstones.
- Chromium with JavaScript disabled loaded an SVG, converted an Entry, and lost access after withdrawal. HTTP checks covered hidden and missing detail, preview and image routes, PNG output, pagination, safe attribution and oversized image fallback.
- Live deployment checks remain in ticket 23.
- After review, `npm run typecheck` and `npm test` passed all 20 tests. Added shared preview and PostgreSQL cases for clipped glyphs and sequence-only null markers, full Unicode term folding, localized 413 and image errors, and no-JS focus on invalid input.
