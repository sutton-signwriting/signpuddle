# 08: Find symbols and FSW patterns inline

**What to build:** Find a symbol or pattern and jump to the precise sign or passage match.

**Blocked by:** [07: Find words inline and return to results](07-inline-word-search.md)

**Status:** resolved

**User stories:** [Spec 16, 18, 20–21, 23–24](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 24 · Inline A `26a6da2`

## Acceptance criteria

- [x] Expose base, optional fill and rotation, and Any, Spatial or Sequence. Offer complete FSW Query with examples, wildcards, ranges, temporal order and variance.
- [x] Check inventory and query bounds before evaluation. Keep fields and matching positions distinct. Never join matches across sign boundaries.
- [x] Use the shared Inline results and return behavior. Preserve options and match anchors across paging and layout changes. Distinguish malformed or broad input from no hits.

## Test requirements

Compare indexed results with individual sign scans, including base 15a, QS15auu, invalid syntax, sequence-only hits and a match late in a passage. Verify position links and both return methods.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. The starting commit was `c2556e5c50847025b2dd5ffb154b8ae1ac11cf2d`.
- The first failing request returned 200 for `QS3ffuu`, which names a base outside the inventory. In `test/search.test.js`, requests now require 422 for invalid bases, variants, range endpoints, syntax, coordinates, variance and item counts. A search exceeding the candidate limit must explain how to narrow it and reveal no partial hits.
- The reference scan compares indexed positions against individual signs for base `15a`, `QS15auu`, sequence-only hits, order, ranges, alternatives, coordinates and variance. Adjacent signs cannot satisfy one combined pattern. The browser fixture distinguishes a sequence in Sign 1 from a spatial match in Passage 64.
- Chromium exercises the ordinary forms over local HTTPS with JavaScript off and on in English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900. Assertions cover example text, localized corrections and zero-hit actions, keyboard focus, overflow, topic and language, descending order, page two, Cards, Reader, Columns, browser Back and Back to results. `test/navigation.test.js` checks accepted and rejected filter combinations for results and Split. `test/admin.test.js` checks that Collection links retain the spoken language.
- After `9a8e3ff`, `/code-review` found that Reader lost the selected hit when reopening Split, and requested stronger localized feedback assertions and shared browser setup. `ab2ac12` retains Passage 64 through Reader’s preview, Escape or its return link, Open Entry and Back to results. The tests check the translated messages for each mode. Standards and Spec reviewers reported no remaining findings.
- `npm run check:ticket -- c2556e5c50847025b2dd5ffb154b8ae1ac11cf2d` passed lint, typechecking and all 467 tests with zero failures, cancellations or skips (exit 0).
