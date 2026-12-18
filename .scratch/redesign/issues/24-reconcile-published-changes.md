# 24: Compare and reconcile a stale edit

**What to build:** Choose what to keep after another writer publishes first.

**Blocked by:** [22: Write, preview and publish an Entry](22-write-and-publish.md)

**Status:** ready-for-agent

**User stories:** [Spec 42–43, 48](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [ ] Show the latest authorized publication alongside the preserved draft, including changed notes, terms and SignWriting. Identify the revision compared and hide restricted content after revocation.
- [ ] Allow explicit choices for differing fields. Carry the result to a reviewable draft without publishing. Revalidate selected values and revisions before a separate Publish.
- [ ] Reject another intervening edit or autosave without replacing either newer version. Preserve the draft through challenges and failures.

## Test requirements

Run two writers and a held lock through compare, choose published notes or draft notes, review and publish. Add a third change during review, loss of access and a tampered selection. Check exact resulting text and retained drafts.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
