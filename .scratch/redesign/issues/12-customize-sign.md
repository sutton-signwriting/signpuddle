# 12: Customize and download a sign

**What to build:** Preview a sign against a chosen background and take the same colors into print, SVG or PNG.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** ready-for-agent

**User stories:** [Spec 29–30](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 23 · Editor scope

## Acceptance criteria

- [ ] Support standalone input, read-only Entry launches and private SignMaker previews. Retain bounded scale and padding and separately validate Line color, Fill color and Background color. Preserve scale 0.25–4, padding 0–64 and the million-pixel limit.
- [ ] Match background tracks the background. Transparent clears the background and matching fill, including underlying strokes at overlaps. Preserve an independent fill. Show a preview-only checkerboard.
- [ ] Keep output consistent, reauthorize downloads and print, handle invalid sizes or failed renders without losing correctable values and leave canonical content unchanged.

## Test requirements

Extend print requests to inspect actual SVG layers and decoded PNG pixels including alpha, overlap, dimensions and independent fill. Check print preview, unsafe colors, limits, revocation and unchanged FSW.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
