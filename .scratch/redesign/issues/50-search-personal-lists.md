# 50: Search Saved and Mine across layouts

**What to build:** Narrow a personal list with any Inline search and return from Split without losing the chosen list.

**Blocked by:** [10: Drill into symbol frequency and back](10-explore-frequency.md), [15: Keep bookmarks for this visit](15-visit-bookmarks.md), [16: Save Entries to an account](16-account-saves.md), [30: Edit owned Entries with View and find Mine](30-owner-edit-and-mine.md)

**Status:** resolved

**User stories:** [Spec 10, 12–16, 22–24](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 18 · Collection `37a27c8`, 20 · Split Entry `3f5d433`, 24 · Inline A `26a6da2`

## Acceptance criteria

- [x] Compose the active visit or account Saved list, or signed-in Mine, with topics, languages and search before ranking, frequency totals and paging. Keep personal responses private.
- [x] Preserve the chosen list, layout, matching position and both page numbers across Split, frequency, language switches and both Back paths. Revalidate on each read. Shared Entry URLs carry no list or owner data.
- [x] Handle removing the last result, changing owner, account switching, revocation and deletion without revealing another person’s selection. Keep the visitor list separate when signing in. Preserve the visit context as such on return, without silently migrating bookmarks to account Saved.

## Test requirements

Use request scans with disjoint owners and overlapping bookmarks. Exercise every search mode, frequency, pages, layouts, browser history, removal and restricted results. Verify totals and clean sharing after an account switch.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for personal list composition, cross-layout state and history preservation, privacy and account-switch revalidation, and keeping visitor and account Saved lists separate. The starting commit was `262f97611bd1b7aec84266df56cc35875d6723e4`.
- The first failing HTTP assertion in `test/visit.test.js` showed that Back after sign-in lost a bookmarked Entry. The visit and Login tests now follow both frequency positions through sign-in, check the visit label, verify an empty account list and reject cross-session forms. Visitor links carry `list=visit` and use the browser’s opaque visit cookie. The signed-in controls still act on account Saved.
- `test/account-saves.test.js` compares two pages with worked lists for disjoint owners and overlapping saves across Word, Symbol, Sign and Query. The checks cover translated term order, topic, matching positions, occurrence and distinct Entry totals, private responses, a changed owner, deleted Entries, edited passages and stale frequency links. Held locks close a session during a scan and change ownership while Split loads. The shared rose cases in `support/roses.js` also cover visitor paging in each mode.
- Chromium in `test/account-saves.test.js` follows personal searches through Cards, Reader, Columns, Split, browser Back and both results links. English, pt-BR and RTL Arabic run at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. Assertions cover touch, keyboard focus, overflow, term and interface language changes, both positions and both pages. The ordinary Word form submits the retained choices and checks the ordered results.
- `test/visit.test.js` checks removal feedback, empty recovery and page movement after another tab removes a bookmark. `test/local.test.js` changes accounts before browser Back and checks the new totals, address bar, page and Share Entry URL. A returning Entry Owner keeps Edit while a withdrawal from public access excludes the same Entry from visit results even with a Collection Grant.
- Removing a Saved Entry from Split returns directly to the filtered results with localized feedback. The held-lock Reader regression deletes the first Mine result while account controls load and verifies a fresh total and preview without the deleted Entry.
- `/code-review` covered `f6f3d27`, `47b684e`, `7290dc0` and `f074b3b` against the starting commit. Standards prompted final membership checks, an ordinary Word submission and shared form, feedback and account helpers. Spec prompted validation of current and originating hits, preservation of authorized controls on visit pages and revalidation of implicit previews. Both reviewers confirmed zero outstanding findings.
- The initial checks exposed a keyboard timing issue and the Cards term-language parameter order. The corrected focused checks passed. A later Arabic downloads timeout passed in isolation and in the final suite without export changes.
- `npm run check:ticket -- 262f97611bd1b7aec84266df56cc35875d6723e4` passed lint, typechecking, build and all 847 serial tests (exit 0). No failures, cancellations, skips or todos. Node emitted experimental SQLite and MockTimers warnings. `git diff --check` passed. Tests used isolated synthetic services and data. No deployment or live proxy checks were performed.
