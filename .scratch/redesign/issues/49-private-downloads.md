# 49: Prepare and retrieve private downloads

**What to build:** Download authorized private CSV or JSON directly or follow a longer preparation to completion.

**Blocked by:** [03: Browse Cards and switch languages](03-browse-cards.md)

**Status:** ready-for-agent

**User stories:** [Spec 80](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage

## Acceptance criteria

- [ ] Show immediate retrieval where eligible and a private receipt, status, progress, failure and retry for longer work. Offer an ordinary refresh link alongside enhanced polling.
- [ ] Check current View, requester, visibility, revision, expiry and Worker Lease as applicable at preparation and retrieval. Background status cannot extend the session.
- [ ] Keep responses private and uncached, without static links or SignMaker feeds. Deny revoked, foreign or expired retrieval without bytes or size information.

## Test requirements

Exercise HTTP downloads and worker preparation in both formats. Expire a result, revoke access after completion and interrupt a worker. Inspect bytes, denied responses, retry and absence from public storage.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
