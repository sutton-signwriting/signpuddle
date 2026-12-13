# 12: Explore frequency and drill down to matching Entries

**Goal:** Let readers discover common symbols and narrow a set of results without losing the original search.

**Blocked by:** [11: Search by symbol, sign and FSW query](11-search-symbols-signs-and-queries.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default profile)

**Model tier recommendation:** default

**Spec:** [Search](../../../docs/spec.md#search)

## Acceptance Criteria

- [x] Show frequency by base or complete symbol with separate occurrence and distinct Entry counts. Keep spatial and sequence counts distinct.
- [x] Provide linked group, base, fill and rotation choices with counts, breadcrumbs, removable filters and matching Entries.
- [x] Use the same authorized result set as search before aggregation. Preserve mode, filters and return page in ordinary links.

## Verification notes

Hand-count a small corpus with repeated symbols and multiple terms. Navigate down and back without JS, then edit and remove Entries. Verify frequency, distinct counts and private isolation.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence
- `npm run typecheck` and all 121 tests in `npm test` passed with Node 22 and disposable PostgreSQL 17.

- Synthetic no-JS Chromium checks covered repeated symbols across fields, two matching terms, separate sequence and spatial counts, punctuation, and exclusion of sequence separators.
- A structural query on page two counted 13 Entries across both pages. After one edit and one tombstone the report counted 11. A complete-symbol report narrowed two sequence matches to one spatial match and returned to the original symbol options.
- Anonymous and unrelated readers received 404 for private reports. A reader with a Collection Grant saw the counts and matching sign positions.

## Standards

Review found no documented violations. Frequency view links could silently reset the selected part and group. They now appear on the overview, and an explicit clear link returns there. The hierarchy and SQL keys share a typed set of levels. Browser setup and sign position mapping now use shared helpers.

## Spec

Review flagged the same filter reset and a misleading validation message for invalid frequency links. The localized error now identifies the frequency view, symbol filter and return page. No scope additions were found.

Review totals were three standards observations and two spec findings. Both reviews identified the silent filter reset as the main concern.
