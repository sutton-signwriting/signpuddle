# 01: Discover Collections in Orbit

**What to build:** Find a readable Collection from the localized directory and open it on a phone, tablet or desktop.

**Blocked by:** None (can start immediately)

**Status:** resolved

**User stories:** [Spec 1–6](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 01 · Orbit C `13509bc`, 17 · Coverage

## Acceptance criteria

- [x] Introduce the shared Orbit header, language and session navigation, violet geometry, white panels, self-hosted type and accessible controls through this page. Keep all other routes usable during adoption.
- [x] Filter by named country with flag, region, language and kind. Retain place links, descriptions, icons, counts, stable paging and permitted creation and draft links.
- [x] Apply visibility before options and totals. Keep filters across locale changes, recover from invalid or empty lists and handle service failure safely.

## Test requirements

Use browse HTTP fixtures with tied names, hidden Collections and two pages. Follow a place and a language switch, clear filters and verify focus, fallback and right-to-left navigation.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. The starting commit was `804f1eaa0656323c0cd930e9101a249f64e413de`.
- `test/browse.test.js` checks hidden options and totals, tied names across two pages, all four filters, named places, escaped descriptions, Entry counts and localized recovery for empty, invalid, out-of-range and unavailable results. `test/admin.test.js` checks private reads, creation, drafts and session links with the synthetic HTTPS issuer.
- Chromium exercises English, Brazilian Portuguese with base Portuguese fallback and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. It checks local artwork and type, white panels, long labels, touch, keyboard focus, filter submission, clearing, place links, switching locale, opening a Collection, Back and error feedback.
- Compared the responsive layout with Orbit C at `13509bc`. The self-hosted mark, violet background and Manrope font match the reference files byte for byte. The directory keeps the language links visible and wraps them on phones.
- After `/code-review`, the HTTP tests also check that hidden region names stay private and that unsupported language filters are omitted without hiding the Collection. Both service failure paths share one localized response. Standards and spec reviewers confirmed no outstanding findings.
- Final `npm run check:ticket -- 804f1eaa0656323c0cd930e9101a249f64e413de` passed lint, typechecking and all 439 tests with no failures or skips (exit 0).
