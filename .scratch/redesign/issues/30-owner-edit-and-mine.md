# 30: Edit owned Entries with View and find Mine

**What to build:** Let the current Entry Owner find and edit their own work while holding only View.

**Blocked by:** [05: Switch Cards, Reader and Columns](05-switch-reading-layouts.md), [22: Write, preview and publish an Entry](22-write-and-publish.md)

**Status:** resolved

**User stories:** [Spec 15, 42, 45, 58, 68](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 18 · Collection `37a27c8`, 20 · Split Entry `3f5d433`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] Persist current ownership separately from draft owner, original creator, attribution and last editor. Initialize from trusted creation records only. Show Mine and owner controls using the same decision as the writer.
- [x] Permit an owner with View to open, save, recover, reconcile and publish an edit on that Entry. Keep Edit over others separate. Enforce required fresh Edit Site Grants and current visibility. Keep the owner exception specific to writer operations when extending Collection Write Authorization.
- [x] Recheck the locked target at publication and draft changes. Never grant unrelated Add, media, deletion, private access or other people’s drafts. Apply Mine before totals and paging.

## Test requirements

Prove success with only View, denial on another Entry and denial after private revocation, missing Site Grant or ownership change during a lock wait. Forge attribution and target IDs. Verify drafts, search and durable revisions.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for Entry ownership authorization, View-only owner edit boundaries, and lock-wait rechecks. Starting commit `8456ff6dbe45a1fbc06924a6c6e65be0ffd83bca`.
- The first failing assertion in `test/writer.test.js` saw 403 when the creator dropped to View and opened Edit. The owner now opens Split, saves, resumes from My drafts, recovers a competing copy, reconciles and publishes. A second editor changes the terms and receives edit credit while ownership and Mine stay with the first writer.
- The writer tests reject forged target IDs, submitted ownership and attribution claims, another issuer with the same subject, another Collection, unauthorized Add and deletion, and access to another writer’s draft. Private revocation hides the Entry, Mine and the draft. A missing or mismatched Edit Site Grant blocks publication and preserves the private draft. Held PostgreSQL locks prove that lost ownership blocks autosave and publication without changing the Entry or writing an audit event.
- Mine filters 13 matching Entries before paging in browse, word and symbol search. Frequency counts exclude unowned and deleted Entries. `test/visit.test.js` checks the signed-out pt-BR prompt and sign-in destination.
- `test/browse.test.js` verifies that migration 029 requires a matching interactive creation audit. `test/web-import.test.js` checks unowned JSON creation and preservation of existing ownership on CSV update. `test/media.test.js` denies a View-only owner an attachment and retains the creator’s initial Add rule. `test/nexus-release.test.js` denies direct owner updates to web and worker roles.
- Playwright Chromium in `test/writer.test.js` exercises English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. Assertions cover touch, keyboard focus, a long term, Back, invalid FSW feedback, draft status, publication and horizontal overflow.
- `/code-review` of `e079225` found a 409 instead of 403 after editor demotion, a duplicated authorization branch and test gaps around ownership, denial responses and frequency counts. `eecc93d` addressed those findings. The Spec recheck found that a denied publication could wait on the Entry. I stopped the initial ticket check to fix this in `a98cb29`. A regression test proved the wait, then all nine focused authorization tests passed (exit 0). The final Standards and Spec reviews each reported zero outstanding findings.
- `npm run check:ticket -- 8456ff6dbe45a1fbc06924a6c6e65be0ffd83bca` passed lint, typechecking, build and all 657 serial tests (exit 0). No failures, cancellations, skips or todos. Node emitted SQLite and MockTimers experimental warnings. The full run logged three `Session cleanup unavailable` messages. All 11 focused writer tests covering the affected browser flows and owner checks passed again in isolation (exit 0) without those messages. `git diff --check` passed.
- All checks used synthetic data and isolated services. Deployment still requires applying migration 029 and the updated runtime grants. No live systems were changed.
