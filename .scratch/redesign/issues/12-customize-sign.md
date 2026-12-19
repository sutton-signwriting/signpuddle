# 12: Customize and download a sign

**What to build:** Preview a sign against a chosen background and take the same colors into print, SVG or PNG.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** resolved

**User stories:** [Spec 29–30](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 23 · Editor scope

## Acceptance criteria

- [x] Support standalone input, read-only Entry launches and private SignMaker previews. Retain bounded scale and padding and separately validate Line color, Fill color and Background color. Preserve scale 0.25–4, padding 0–64 and the million-pixel limit.
- [x] Match background tracks the background. Transparent clears the background and matching fill, including underlying strokes at overlaps. Preserve an independent fill. Show a preview-only checkerboard.
- [x] Keep output consistent, reauthorize downloads and print, handle invalid sizes or failed renders without losing correctable values and leave canonical content unchanged.

## Test requirements

Extend print requests to inspect actual SVG layers and decoded PNG pixels including alpha, overlap, dimensions and independent fill. Check print preview, unsafe colors, limits, revocation and unchanged FSW.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. The starting commit was `599154eaede9d288cd9ce8fecf3f47b328fbbfe5`.
- The first failing HTTP assertion in `test/print.test.js` found the default white symbol fill in place of the selected green. The suite checks separate colors, rejects unsafe input, exercises scale and padding endpoints and the million-pixel limit, and verifies unchanged Entry FSW. Invalid sizes and busy renderers return a correction form with safe values.
- Chromium decodes both SVG and PNG for two overlapping hands. The tests sample the line, background, palm, obscured stroke and exposed foreground stroke in all four matching and transparency combinations. They compare SVG downloads and print images with previews, including scaled and padded dimensions.
- Local HTTPS tests use disposable PostgreSQL and a restricted role. The English, pt-BR and RTL Arabic workflows run with scripts off and on at 390 × 844, 768 × 1024 and 1440 × 900. Assertions cover the read-only Entry link, editable standalone input, keyboard focus, touch, Back, localized errors, correction, overflow and a checkerboard confined to screen previews.
- `test/browse.test.js` covers handing a changed SignMaker preview to Customize by POST without putting it in the URL. `test/translate.test.js` checks SVG, PNG and print before and after revoking a private Collection Grant, including non-disclosure on denial.
- Review of `9ec927a` identified translucent outer pixels at fractional scale, lost browser number formats, missing Entry link assertions and duplicate display action handling. The first full check was stopped for fixes. Regression tests reproduced the alpha and input failures. In `91844be`, the background covers the rounded canvas, scale accepts `.5` and `1e0`, and the display forms share retry action ordering. All 10 print tests passed.
- Both Standards and Spec reviewers rechecked the cumulative diff through `91844be` and reported no remaining findings.
- `npm run check:ticket -- 599154eaede9d288cd9ce8fecf3f47b328fbbfe5` passed lint, typechecking and all 482 tests with zero failures, cancellations or skips (exit 0).
