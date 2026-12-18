# 39: Confirm deletion against the current Entry

**What to build:** Let a manager remove only the revision they explicitly reviewed.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** ready-for-agent

**User stories:** [Spec 56](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [ ] Show the named Entry and Collection, consequences, cancel and explicit confirmation to Manage or higher. Require recent sign-in, then return to review without deleting.
- [ ] Recheck session, policy, applicable authority and locked revision before withdrawal. On a newer publication block deletion and link to the current readable Entry for another review.
- [ ] Withdraw public media and stale exports before committing the tombstone. Keep deleted work out of lists, search, downloads and personal results.

## Test requirements

Exercise writer and media forms for success, cancellation, step-up, competing publication and lost authority behind a lock. Assert no premature withdrawal, failed storage rollback and absence from subsequent reads.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
