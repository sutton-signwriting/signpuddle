# 01: Discover Collections in Orbit

**What to build:** Find a readable Collection from the localized directory and open it on a phone, tablet or desktop.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**User stories:** [Spec 1–6](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 01 · Orbit C `13509bc`, 17 · Coverage

## Acceptance criteria

- [ ] Introduce the shared Orbit header, language and session navigation, violet geometry, white panels, self-hosted type and accessible controls through this page. Keep all other routes usable during adoption.
- [ ] Filter by named country with flag, region, language and kind. Retain place links, descriptions, icons, counts, stable paging and permitted creation and draft links.
- [ ] Apply visibility before options and totals. Keep filters across locale changes, recover from invalid or empty lists and handle service failure safely.

## Test requirements

Use browse HTTP fixtures with tied names, hidden Collections and two pages. Follow a place and a language switch, clear filters and verify focus, fallback and right-to-left navigation.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
