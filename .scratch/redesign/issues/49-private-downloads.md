# 49: Prepare and retrieve private downloads

**What to build:** Download authorized private CSV or JSON directly or follow a longer preparation to completion.

**Blocked by:** [03: Browse Cards and switch languages](03-browse-cards.md)

**Status:** resolved

**User stories:** [Spec 80](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage

## Acceptance criteria

- [x] Show immediate retrieval where eligible and a private receipt, status, progress, failure and retry for longer work. Offer an ordinary refresh link alongside enhanced polling.
- [x] Check current View, requester, visibility, revision, expiry and Worker Lease as applicable at preparation and retrieval. Background status cannot extend the session.
- [x] Keep responses private and uncached, without static links or SignMaker feeds. Deny revoked, foreign or expired retrieval without bytes or size information.

## Test requirements

Exercise HTTP downloads and worker preparation in both formats. Expire a result, revoke access after completion and interrupt a worker. Inspect bytes, denied responses, retry and absence from public storage.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for private download authorization, Worker Lease and expiry checks, non-extending status polls and uncached, non-disclosing retrieval. Starting commit `1e5640ea8bae02c49093d624253ea3f383d4f7c4`.
- The first failing HTTP assertion in `test/exports.test.js` found only “Processing” for a queued job. The receipt tests follow the status link through queuing, processing and completion, check the Entry count, and compare session activity before and after polling. A separate lock test closes the session during retrieval and checks that neither status nor Range requests disclose data.
- The worker tests hold locks across revocation, archive, revision changes, expiry and Worker Lease takeover. They check discarded files, the surviving attempt and prepared bytes. Retry tests cover an exhausted lease, foreign requester, superseded revision, replay and successful replacement.
- The HTTP tests decode immediate CSV and JSON and inspect prepared files in both formats. They check private, no-store responses, expiry cleanup, absence from nginx and empty denials without size or range headers for foreign, expired and revoked requests.
- Playwright Chromium exercises English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. It checks keyboard focus, touch, long names, failure feedback, retry, ordinary refresh, enhanced polling, downloaded JSON and Back navigation.
- Review regressions close the session during both direct and prepared reads, expire the result during a session recheck and remove a file while its receipt is current. All return empty 404 responses. The replacement tests verify removal of superseded and expired files after commit. Replaying a failed request returns an empty denial and leaves the replacement row unchanged.
- Chromium observes a running Worker Lease heartbeat advance the count to 201 Entries through repeated automatic checks. After a simulated network error the ordinary refresh link still works. On revocation the next poll clears private details and focuses the localized message.
- `/code-review` covered `8aa1ac2`, `61ff16a` and `37003d6` against the starting commit. Standards identified gaps in polling and denial assertions and duplication in access checks, polling delays and tests. Spec identified stale authorization after waits, orphaned private files on replacement and a missing `LeaseLost` signal. Both reviewers confirmed zero remaining findings after fixes.
- `npm run check:ticket -- 1e5640ea8bae02c49093d624253ea3f383d4f7c4` passed lint, typechecking, build and all 837 serial tests, including 48 export tests (exit 0). Zero failures, cancellations, skips or todos. Node emitted experimental SQLite and MockTimers warnings. `git diff --check` passed. Tests used isolated synthetic data and services. Deployment and live proxy verification remain outside this ticket.
