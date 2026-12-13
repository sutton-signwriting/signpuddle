# 11: Search by symbol, sign and FSW query

**Goal:** Let readers locate a sign or a pattern inside either an Entry sign or an individual sign in a passage.

**Blocked by:** [09: Resume a draft and publish an Entry](09-resume-and-publish-drafts.md), [10: Find Entries by spoken-language terms](10-search-by-word.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default profile)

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
- After review, `npm run typecheck`, all 12 search tests and all 117 tests in `npm test` passed.
- Apply migration 010 and the view grants in README.md. Live staging checks remain in ticket 23.

## Standards

Review of `3fe8042` found two behavior issues.

- The candidate cap reported a timeout and suggested narrowing a word. The new localized pattern message and a regression with 5,056 passage positions cover this case.
- The deadline check preceded the final match evaluation. It now includes time spent on the last candidate.

The review also raised five maintainability concerns.

- The return-path parser called every search `words` and reused `key` for a boolean. It now uses a common `submitted` flag and keeps the normalized key specific to words.
- String slicing represents query alternatives. Position fields now use the shared Field type. Validated alternatives remain compact FSW strings until SQL binding.
- Each mode now handles its own options and pattern parsing.
- The two searches now share transaction handling and page size. Small pagination and no-JS browser setup snippets remain local.
- The README and test setups each list view grants. They remain explicit so each role's permissions can be checked independently.

## Spec

Structural queries without exact variants rejected valid sequence separators. Core 2.0.1 turns `S00000` into `S000uu` when wildcarding. The conversion now preserves the marker. A no-JS regression verifies all 13 matches across two pages with sequence and location options. Review found no scope additions.

Review totals were seven standards findings, including a missed deadline check, and one spec finding involving sequence separators.
