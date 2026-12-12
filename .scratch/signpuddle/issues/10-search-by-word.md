# 10: Find Entries by spoken-language terms

**Goal:** Let readers find a sign by an exact term, prefix or fragment and share the results URL.

**Blocked by:** [03: Read Entries and convert SignWriting at explicit boundaries](03-read-and-convert-entries.md)

**Status:** open

**Model tier recommendation:** default

**Spec:** [Search](../../../docs/spec.md#search)

## Acceptance Criteria

- [ ] Serve a localized GET search form with exact, prefix and contains modes. Normalize NFC, case and whitespace while preserving original spellings.
- [ ] Index term keys for exact, prefix and substring lookup. Escape literal wildcards and bound input and page size.
- [ ] Rank and deduplicate Entries, display matching terms, preserve filters across pages and sort ties by stable ID. Exclude deleted and unreadable data before counting.

## Verification notes

Search synthetic accented, decomposed, repeated and wildcard-bearing terms with JS disabled. Verify stable pagination, empty results, matching details and hidden Collection denial. Inspect plans with a populated test database.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
