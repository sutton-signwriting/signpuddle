# 11: Search by symbol, sign and FSW query

**Goal:** Let readers locate a sign or a pattern inside either an Entry sign or an individual sign in a passage.

**Blocked by:** [09: Resume a draft and publish an Entry](09-resume-and-publish-drafts.md), [10: Find Entries by spoken-language terms](10-search-by-word.md)

**Status:** resolved

**Model tier recommendation:** default

**Spec:** [Search](../../../docs/spec.md#search)

## Acceptance Criteria

- [x] Build rebuildable sign and symbol projections with ordered sequence and spatial occurrences, base, fill, rotation and coordinates. Update them atomically with each Entry change.
- [x] Offer no-JS symbol controls, canonical sign equality, sign-derived structural queries and validated FSW query input. Preserve selected options and point to matching positions.
- [x] Use core query semantics for sequence, ranges, wildcards, locations and variance. Narrow candidates with indexes, then evaluate per sign. Bound complexity and execution time and reject partial parses.
- [x] Remove obsolete matches after edit or deletion and support per-Collection reindexing.

## Verification notes

Compare indexed results with a reference scan across synthetic multi-sign texts. Cover sequence order, exact versus variant, coordinate boundaries, terms split across signs, malformed input, reindex and changed visibility.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck`, `npm run build && node --test test/search.test.js test/admin.test.js` and `npm test` passed on Node 22 and disposable PostgreSQL 17. All 115 tests passed.
- No-JS Chromium exercised symbol and sign options, reloads and position links. HTTP checks compared core results per sign across synthetic passages and covered malformed queries, private grants, visibility changes, atomic edits, reindexing and tombstones.
- Ran `EXPLAIN (ANALYZE, BUFFERS)` as a non-owner with 5,101 synthetic Entries. Equality used the FSW index and `QS10011` used the symbol tuple index. A base-only search exceeded 5,000 candidate positions and was rejected.
- Apply migration 010 and the view grants in README.md. Live staging checks remain in ticket 23.
