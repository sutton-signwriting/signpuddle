# 23: Resume private drafts after interruption

**What to build:** See save progress, resume from My drafts and choose what to do with a late or competing copy.

**Blocked by:** [22: Write, preview and publish an Entry](22-write-and-publish.md)

**Status:** ready-for-agent

**User stories:** [Spec 44–47](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 19 · In place C `7397214`, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [ ] Provide empty and populated My drafts, manual save, resume and explicit version-specific discard. Show saving, saved, unsaved and failed states. Serialize autosave with the chosen submit action without extending idle time.
- [ ] Preserve bounded work before a challenge. Accept a late deposit only once for its original binding. Keep drafts out of URLs, Login, persistent browser storage and logs.
- [ ] Compare competing copies and allow explicit restore or discard. Recheck access, principal and revisions after reauthentication or restart. Refuse stale operations and disclose nothing to a different account.

## Test requirements

Use writer and authorization fixtures with two tabs, failed autosave, delayed logout, forged binding, changed issuer and restart. Verify exact texts and revision counts after resume, discard and cancellation.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
