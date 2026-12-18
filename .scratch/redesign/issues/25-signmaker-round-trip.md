# 25: Return a SignMaker edit to its caller

**What to build:** Open SignMaker from a supported sign field without losing the surrounding task.

**Blocked by:** [09: Build and match a sign inline](09-inline-sign-search.md), [22: Write, preview and publish an Entry](22-write-and-publish.md)

**Status:** ready-for-agent

**User stories:** [Spec 19, 28, 49](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 23 · Editor scope, 24 · Inline A `26a6da2`

## Acceptance criteria

- [ ] Style the standalone blank and Entry-seeded form, feed selection, preview, search and Customize handoffs. Keep plain FSW available on load or feed failure.
- [ ] Cover writer, Entry preview and Inline Sign search. Preserve the existing workspace including palette, board, coordinate, variant, sequence, lane and independent search behavior.
- [ ] Accept validates into the invoking field and triggers normal input handling. Cancel retains the exact previous value. Restore focus and keep unrelated fields and submission private.

## Test requirements

Exercise writer, search and tool forms, inaccessible dictionary or alphabet feeds, invalid input and canceled or accepted edits. Check narrow-screen access to dialog controls and no publication or accidental form submit.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
