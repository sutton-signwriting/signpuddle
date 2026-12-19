# 10: Drill into symbol frequency and back

**What to build:** Explore frequencies within any filtered search and return to the originating page.

**Blocked by:** [08: Find symbols and FSW patterns inline](08-inline-symbol-query.md), [09: Build and match a sign inline](09-inline-sign-search.md)

**Status:** resolved

**User stories:** [Spec 22–24](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 24 · Inline A `26a6da2`

## Acceptance criteria

- [x] Count occurrences and distinct Entries before paging, separating sequence and spatial use and excluding separators. Offer group, base and full symbol views.
- [x] Drill through group, base, fill and rotation with counts, breadcrumbs, removable constraints, clear and matching position links. Keep the originating page independent of drilldown paging.
- [x] Retain mode options and layout from results through Split and back. Reapply visibility and handle invalid focus or an emptied selection.

## Test requirements

Check worked counts with repeated symbols in both fields and several pages. Narrow, change layout, open a position, return, remove and clear. Compare after revocation and deletion.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. The starting commit was `8cf412ca90436f76cec42623704566d03d999a95`.
- The first failing request in `test/admin.test.js` exposed passage links for a sequence found only in Sign 1. The focused report now links only to Sign 1. After Collection Grant revocation both the report and drilldown return 404 without the private name, term or position.
- In `test/search.test.js`, 25 matching Entries each contribute four spatial S100 occurrences, two sequence S100 occurrences and one spatial S15a. The assertions exclude sequence separators and a different topic, verify distinct Entry counts and check one link per matching field and position. Existing sign, query and symbol cases exercise mode options, variants and paging.
- Chromium over local HTTPS covers English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. From word results page three, the test changes to Columns on drilldown page two, opens Passage 2, uses browser Back and Split’s return link, and checks focus, term language, filters, layout and the originating page.
- The group-to-rotation workflow checks counts, breadcrumbs, removal and clearing. Empty page recovery and deletion check first-page navigation, a single focused status and removal of stale matches. Invalid focus returns 422. `test/navigation.test.js` checks the generated drilldown and return paths.
- Review of `bde90b8` identified loss of the original Reader selection and gaps in fallback, feedback and focus coverage. A failing Reader test reproduced the lost Passage 2 anchor. In `ee72637`, the test follows Sign 1 through Split, verifies the missing Arabic term and restores Passage 2 on the original results. Navigation tests reject malformed or unrelated return selections. The localized matrix checks invalid and empty focus feedback, plus precise browser Back focus with scripts. The SQL, bindings and language preference now travel together.
- Both Standards and Spec reviewers rechecked the cumulative diff through `ee72637` and reported no remaining findings.
- The first ticket check was stopped for review fixes. An existing Collection layout assertion in `test/browse.test.js` reported overflow during that run and passed on the final run. `npm run check:ticket -- 8cf412ca90436f76cec42623704566d03d999a95` passed lint, typechecking and all 474 tests with zero failures, cancellations or skips (exit 0).
