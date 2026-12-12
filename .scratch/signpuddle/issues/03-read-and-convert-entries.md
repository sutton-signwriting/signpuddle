# 03: Read Entries and convert SignWriting at explicit boundaries

**Goal:** Show a bookmarked Entry with valid signs, readable metadata and an explicit SWU conversion option.

**Blocked by:** [02: Browse public Collections by flag and language](02-browse-localized-collections.md)

**Status:** open

**Model tier recommendation:** default

**Spec:** [FSW boundary](../../../docs/spec.md#fsw-boundary)

## Acceptance Criteria

- [ ] Store Entries, ordered terms and legacy IDs with Collection-scoped uniqueness, attribution, revisions and timestamps. List visible Entries with counts and stable links.
- [ ] Use `@sutton-signwriting/core` to validate a complete sign and passage, preserving sequence, positions, lanes and punctuation. Reject mixed, trailing or invalid data. Store only canonical FSW in Entry fields.
- [ ] Offer a no-JS preview form with explicit FSW or SWU input and a copy-as-SWU control. Render bounded SVG and PNG using `@sutton-signwriting/font-db` with a text fallback.
- [ ] Show terms, text, source, detail and safe attribution. Check the parent Collection on detail, preview-by-ID and image requests.

## Verification notes

Round-trip synthetic signs and multi-sign passages through SWU and compare canonical FSW. Test duplicate sid across Collections, malformed trailing input, rendering limits and a hidden parent in an HTTP browser.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
