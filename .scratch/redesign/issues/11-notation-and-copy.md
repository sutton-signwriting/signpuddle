# 11: Preview and copy FSW or SWU

**What to build:** Choose an encoding for a sign or passage and copy exactly what the Notation panel displays.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** ready-for-agent

**User stories:** [Spec 28, 43](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [ ] Default to FSW. Switch explicitly to SWU and back. Keep preview input private and independent for each field, including after a correction.
- [ ] Return selectable text in the requested encoding with ordinary forms. Enhance with clipboard copy and truthful success or fallback feedback.
- [ ] Validate the complete value and work bounds. Show localized errors and text on render failure. Neither preview nor copy changes the Entry.

## Test requirements

Round-trip a sign with sequence and a passage with lanes and punctuation. Check actual copied or selected text, mixed and trailing input rejection, inaccessible sources and unchanged revision.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
