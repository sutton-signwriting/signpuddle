# 10: Find Entries by spoken-language terms

**Goal:** Let readers find a sign by an exact term, prefix or fragment and share the results URL.

**Blocked by:** [03: Read Entries and convert SignWriting at explicit boundaries](03-read-and-convert-entries.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default profile)

**Model tier recommendation:** default

**Spec:** [Search](../../../docs/spec.md#search)

## Acceptance Criteria

- [x] Serve a localized GET search form with exact, prefix and contains modes. Normalize NFC, case and whitespace while preserving original spellings.
- [x] Index term keys for exact, prefix and substring lookup. Escape literal wildcards and bound input and page size.
- [x] Rank and deduplicate Entries, display matching terms, preserve filters across pages and sort ties by stable ID. Exclude deleted and unreadable data before counting.

## Verification notes

Search synthetic accented, decomposed, repeated and wildcard-bearing terms with JS disabled. Verify stable pagination, empty results, matching details and hidden Collection denial. Inspect plans with a populated test database.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck`, `npm run build && node --test test/search.test.js test/admin.test.js` and `npm test` passed on Node 22 with disposable PostgreSQL 17. All 108 tests passed.
- Chromium with JavaScript disabled exercised the localized form, reload, Entry links, original spellings and paged results against a synthetic reference scan. HTTP checks covered invalid input, no matches, timeouts, private grants, hidden Collections and tombstones.
- Ran `EXPLAIN (ANALYZE, BUFFERS)` on the application queries as a non-owner with 30,000 synthetic Entries after analyzing the tables. Exact `sample19999` and prefix `sample1999` used the pattern B-tree. Contains `ple1999` used the trigram GIN bitmap scan.
- Apply migration 009 and the view grants in README.md. Live proxy and staging checks remain in ticket 23.
- After review, `npm run typecheck` and all 110 tests in `npm test` passed. Regression checks covered a private Collection without direct SELECT on terms, a full-length Unicode search through sign-in and localized throttling. Repeated the plan checks with the final migration and confirmed the same index choices.
