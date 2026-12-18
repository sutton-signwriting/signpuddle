# 30: Edit owned Entries with View and find Mine

**What to build:** Let the current Entry Owner find and edit their own work while holding only View.

**Blocked by:** [05: Switch Cards, Reader and Columns](05-switch-reading-layouts.md), [22: Write, preview and publish an Entry](22-write-and-publish.md)

**Status:** ready-for-agent

**User stories:** [Spec 15, 42, 45, 58, 68](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 18 · Collection `37a27c8`, 20 · Split Entry `3f5d433`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] Persist current ownership separately from draft owner, original creator, attribution and last editor. Initialize from trusted creation records only. Show Mine and owner controls using the same decision as the writer.
- [ ] Permit an owner with View to open, save, recover, reconcile and publish an edit on that Entry. Keep Edit over others separate. Enforce required fresh Edit Site Grants and current visibility. Keep the owner exception specific to writer operations when extending Collection Write Authorization.
- [ ] Recheck the locked target at publication and draft changes. Never grant unrelated Add, media, deletion, private access or other people’s drafts. Apply Mine before totals and paging.

## Test requirements

Prove success with only View, denial on another Entry and denial after private revocation, missing Site Grant or ownership change during a lock wait. Forge attribution and target IDs. Verify drafts, search and durable revisions.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
