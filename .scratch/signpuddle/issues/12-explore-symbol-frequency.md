# 12: Explore frequency and drill down to matching Entries

**Goal:** Let readers discover common symbols and narrow a set of results without losing the original search.

**Blocked by:** [11: Search by symbol, sign and FSW query](11-search-symbols-signs-and-queries.md)

**Status:** open

**Model tier recommendation:** default

**Spec:** [Search](../../../docs/spec.md#search)

## Acceptance Criteria

- [ ] Show frequency by base or complete symbol with separate occurrence and distinct Entry counts. Keep spatial and sequence counts distinct.
- [ ] Provide linked group, base, fill and rotation choices with counts, breadcrumbs, removable filters and matching Entries.
- [ ] Use the same authorized result set as search before aggregation. Preserve mode, filters and return page in ordinary links.

## Verification notes

Hand-count a small corpus with repeated symbols and multiple terms. Navigate down and back without JS, then edit and remove Entries. Verify frequency, distinct counts and private isolation.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
