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

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for stale-edit concurrency and conflict reconciliation. The starting commit was `bc2f49fdc29d9ac15f7291a4482a1d5cfb2603a3`.
- The first HTTP assertion in `test/writer.test.js` failed because the comparison omitted the published revision. The two-writer tests now check published, draft and base revisions, exact multiline notes, ordered terms, both SignWriting fields and the original writer’s private access.
- Selecting published notes and SignWriting with draft terms saves a private revision. Only a separate Publish changes the Entry. Restoring a late edit keeps its original base and requires comparison. Incomplete, injected, unknown and replayed choices cannot replace either version. Unfinished FSW survives review and fails publication.
- Held locks exercise Entry drift, private access revocation and logout. The responses hide restricted data, and the original writer can resume after signing in again. During review, a third publication or autosave blocks Publish with 409. The tests check the exact Entry, draft and late copy afterward.
- Chromium exercises English, Brazilian Portuguese and RTL Arabic with JavaScript off and on at 390 × 844, 768 × 1024 and 1440 × 900. It checks alert focus, required keyboard choices, touch, long notes, LTR notation, overflow, review, retained draft notes and separate publication. A language switch keeps partial choices only while the revisions match.
