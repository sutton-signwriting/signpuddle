# 02: Browse public Collections by flag and language

**Goal:** Let a visitor choose a locale, find a Collection by country or language and bookmark it without JavaScript.

**Blocked by:** [01: Report service and database health](01-report-service-health.md)

**Status:** open

**Model tier recommendation:** default

**Spec:** [Browse and SignWriting](../../../docs/spec.md#browse-and-signwriting)

## Acceptance Criteria

- [ ] Apply migrations for Collections with stable IDs, legacy sgn, geography, policy, visibility and revisions. Validate subdivision parentage and seed synthetic public and private examples.
- [ ] Render Nunjucks browse and Collection pages with flags, names, icons, kind, language, region, filters and deterministic paging. Exclude hidden and archived Collections from results and counts.
- [ ] Support BCP 47 prefixes, a locale switch preserving destination, versioned UI Catalogs, regional → language → English fallback, lang and RTL direction. Keep protocol routes unprefixed.
- [ ] Escape rendered metadata. Give private and missing direct links the same 404.

## Verification notes

Browse with JS disabled in English, pt-BR and an RTL locale. Remove a regional translation, switch languages on a filtered page and attempt direct access to a hidden ID.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
