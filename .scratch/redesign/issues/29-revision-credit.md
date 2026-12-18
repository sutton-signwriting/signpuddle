# 29: Read original credit and revision history

**What to build:** Identify who first contributed an Entry and what changed in later revisions.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** ready-for-agent

**User stories:** [Spec 26, 42, 57](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] Preserve original public credit independently of editable attribution, current owner and last editor. Show known dates, revisions, changed categories and safe editor credit in Split.
- [ ] Record history with successful creation and revision, including updates through existing imports and media changes that advance revision. Keep earlier gaps explicit. Never manufacture names from private identifiers.
- [ ] Apply current Entry visibility to history. Keep account keys, private evidence and internal audit records out of public output. Use a localized fallback where necessary.

## Test requirements

Publish as two different writers and update a synthetic imported Entry. Assert original credit survives, revisions appear exactly once, failed transactions leave no history and revocation hides all detail.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
