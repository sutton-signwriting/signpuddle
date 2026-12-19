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

## Verification evidence

- The session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for private download authorization, Worker Lease and expiry checks, non-extending status polls and uncached, non-disclosing retrieval. Starting commit `1e5640ea8bae02c49093d624253ea3f383d4f7c4`.
- The first failing HTTP assertion in `test/exports.test.js` found only “Processing” for a queued job. The receipt tests follow the status link through queuing, processing and completion, check the Entry count, and compare session activity before and after polling. A separate lock test closes the session during retrieval and checks that neither status nor Range requests disclose data.
- The worker tests hold locks across revocation, archive, revision changes, expiry and Worker Lease takeover. They check discarded files, the surviving attempt and prepared bytes. Retry tests cover an exhausted lease, foreign requester, superseded revision, replay and successful replacement.
- The HTTP tests decode immediate CSV and JSON and inspect prepared files in both formats. They check private, no-store responses, expiry cleanup, absence from nginx and empty denials without size or range headers for foreign, expired and revoked requests.
- Playwright Chromium exercises English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. It checks keyboard focus, touch, long names, failure feedback, retry, ordinary refresh, enhanced polling, downloaded JSON and Back navigation.
