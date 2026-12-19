# 09: Build and match a sign inline

**What to build:** Paste or compose a sign above results and decide which differences matter.

**Blocked by:** [07: Find words inline and return to results](07-inline-word-search.md)

**Status:** resolved

**User stories:** [Spec 16, 19, 21, 23–24, 49](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 23 · Editor scope, 24 · Inline A `26a6da2`

## Acceptance criteria

- [x] Provide plain FSW and the existing SignMaker launch. Cancel preserves text, Accept updates only the search field and an explicit search submits it.
- [x] Offer Exact and Structural with Sequence, Variants and Locations. Validate the full sign and keep existing bounded structural semantics, including sequence separators.
- [x] Restore applicable options, match positions, language, layout and page after opening Split. Offer correction, narrowing or the empty-result actions as appropriate.

## Test requirements

Run sign search fixtures differing only by sequence, location or variant. Verify exact versus structural pages, invalid and expensive input, SignMaker round trips and browser Back.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. The starting commit was `09868312cbd742473ac25cd09f218b1a0b1b65e5`.
- The first failing request returned a generic 422 page for a sign with a trailing suffix. In `test/search.test.js`, malformed signs now prompt for a complete sign. A 17-symbol pattern is rejected, and a search exceeding the candidate limit retains the input with narrowing advice and no partial matches.
- A four-sign passage isolates the effects of a sequence separator, a moved symbol and a variant. Assertions check the precise positions returned by Exact, Structural and each individual option. A 13-Entry fixture checks both modes on page two.
- Chromium over local HTTPS exercises English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. Assertions cover localized correction, empty-result actions, keyboard focus, overflow and the return from Passage 64 through Split, browser Back and Reader in all three layouts. With JavaScript, Cancel and Accept restore launch focus, retain options and wait for explicit submission. The plain FSW form works in both modes.
- `test/admin.test.js` checks the spoken language on Collection links. `test/navigation.test.js` checks filter validation for results and Split returns.
- Review of `6d22544` found that invalid SignMaker posts lost the submitted value and that a malformed request was tested twice. A regression test first reproduced the blank field, then verified that the 422 form retains the overflowing sign without adding it to links. The duplicate request was removed.
- Both Standards and Spec reviewers rechecked the cumulative diff through `5efb6ca` and reported no remaining findings.
- `npm run check:ticket -- 09868312cbd742473ac25cd09f218b1a0b1b65e5` passed lint, typechecking and all 471 tests with zero failures, cancellations or skips (exit 0).
