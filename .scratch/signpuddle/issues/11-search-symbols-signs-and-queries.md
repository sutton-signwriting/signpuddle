# 11: Search by symbol, sign and FSW query

**Goal:** Let readers locate a sign or a pattern inside either an Entry sign or an individual sign in a passage.

**Blocked by:** [09: Resume a draft and publish an Entry](09-resume-and-publish-drafts.md), [10: Find Entries by spoken-language terms](10-search-by-word.md)

**Status:** open

**Model tier recommendation:** default

**Spec:** [Search](../../../docs/spec.md#search)

## Acceptance Criteria

- [ ] Build rebuildable sign and symbol projections with ordered sequence and spatial occurrences, base, fill, rotation and coordinates. Update them atomically with each Entry change.
- [ ] Offer no-JS symbol controls, canonical sign equality, sign-derived structural queries and validated FSW query input. Preserve selected options and point to matching positions.
- [ ] Use core query semantics for sequence, ranges, wildcards, locations and variance. Narrow candidates with indexes, then evaluate per sign. Bound complexity and execution time and reject partial parses.
- [ ] Remove obsolete matches after edit or deletion and support per-Collection reindexing.

## Verification notes

Compare indexed results with a reference scan across synthetic multi-sign texts. Cover sequence order, exact versus variant, coordinate boundaries, terms split across signs, malformed input, reindex and changed visibility.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
