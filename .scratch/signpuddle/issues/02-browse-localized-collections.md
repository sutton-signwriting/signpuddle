# 02: Browse public Collections by flag and language

**Goal:** Let a visitor choose a locale, find a Collection by country or language and bookmark it without JavaScript.

**Blocked by:** [01: Report service and database health](01-report-service-health.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default)

**Model tier recommendation:** default

**Spec:** [Browse and SignWriting](../../../docs/spec.md#browse-and-signwriting)

## Acceptance Criteria

- [x] Apply migrations for Collections with stable IDs, legacy sgn, geography, policy, visibility and revisions. Validate subdivision parentage and seed synthetic public and private examples.
- [x] Render Nunjucks browse and Collection pages with flags, names, icons, kind, language, region, filters and deterministic paging. Exclude hidden and archived Collections from results and counts.
- [x] Support BCP 47 prefixes, a locale switch preserving destination, versioned UI Catalogs, regional → language → English fallback, lang and RTL direction. Keep protocol routes unprefixed.
- [x] Escape rendered metadata. Give private and missing direct links the same 404.

## Verification notes

Browse with JS disabled in English, pt-BR and an RTL locale. Remove a regional translation, switch languages on a filtered page and attempt direct access to a hidden ID.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck`, `node --test test/browse.test.js` after building, and `npm test` passed with disposable PostgreSQL 17 and a non-owner web role.
- Chromium with JavaScript disabled filtered in English, switched to pt-BR (the regional file omits the heading, so it inherited Portuguese), and opened the same Collection in RTL Arabic.
- HTTP checks covered hidden and missing 404s, escaping, filter counts, tied names across pages, locale negotiation and unprefixed health. PostgreSQL rejected unknown and mismatched subdivisions.
- Signed-in locale selection follows session integration in ticket 04. Live Nexus checks remain in ticket 23.
- After review, all nine tests passed, including localized 422 and 503 errors, flag links, language constraints and preserving the hidden ID when switching locales on a 404.
