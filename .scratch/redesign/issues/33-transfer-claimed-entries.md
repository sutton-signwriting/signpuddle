# 33: Transfer still-owned Entries on a claim

**What to build:** Let a returning contributor edit an imported Entry through ordinary controls after verified restoration.

**Blocked by:** [31: Preserve historical ownership on import](31-import-owner-evidence.md), [32: Restore each Collection’s highest historical grant](32-restore-historical-grants.md)

**Status:** ready-for-agent

**User stories:** [Spec 15, 57–60, 63](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 18 · Collection `37a27c8`, 20 · Split Entry `3f5d433`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] In the verified consumer transaction resolve the issuer and subject once. Transfer only Entries whose trusted current historical ownership matches the exact name, even where that name has no grant. Preserve prior reassignment and original attribution.
- [ ] Deduplicate overlapping references and record a durable effect and audit with the binding and any grant changes. Serialize with other claims, import and manual ownership changes. Keep inactive resources hidden.
- [ ] Show restored work in Mine and allow editing with View and applicable site privileges. Keep imported Split Entries free of prompts, links and banners for historical linking. An original public credit alone must never unlock Edit.

## Test requirements

Combine synthetic import, claim and writer requests. Check overlapping names, casing, existing reassignment, missing View, missing Site Grant, and two owners racing. Fail an audit and prove no partial binding, transfer or grant survives.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
