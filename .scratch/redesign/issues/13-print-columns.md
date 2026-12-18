# 13: Preview and print passage columns

**What to build:** Adjust a passage for print and inspect its pages before printing.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** ready-for-agent

**User stories:** [Spec 31, 50](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 23 · Editor scope

## Acceptance criteria

- [ ] Use Orbit controls for bounded width, height and spacing from standalone FSW, a read-only Entry or a private SignText preview. Keep width 64–640, height 64–880 and spacing 0–64.
- [ ] Preserve the existing pagination algorithm, lane shifts, punctuation bounds, order down then right, scaling warnings and page breaks. Exclude controls from print.
- [ ] Return localized corrections, preserve input, recheck source access and leave Entry and draft unchanged.

## Test requirements

Use the print suite’s multi-page worked example and compare positions, overflow and page count in preview and print. Include an invalid dimension, narrow page, RTL and revoked source.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
