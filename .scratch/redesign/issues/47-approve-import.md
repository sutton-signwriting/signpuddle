# 47: Approve, resume and verify an import

**What to build:** Approve the reviewed batch and follow it through pauses, retry or completion.

**Blocked by:** [46: Upload and inspect a private import](46-review-import.md)

**Status:** ready-for-agent

**User stories:** [Spec 76–77](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage

## Acceptance criteria

- [ ] Show approval only for a valid current preview. Bind digest, job, actor, Collection and policy and content revisions. Explain stale and expired previews and require review again after renewal.
- [ ] Reauthorize approval and application separately. Display progress, paused authorization, safe failure and bounded retry. Preserve Worker Lease checks and background session limits.
- [ ] Apply all rows once or none, with a completion receipt and updated search results. A stale worker cannot replace its successor. Retrieving a receipt never repeats application.

## Test requirements

Drive ordinary approval and status forms plus worker entry points. Race policy and content changes, expired session, lease takeover, duplicate approval and restart. Verify applied counts, retained credit and no partial updates.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
