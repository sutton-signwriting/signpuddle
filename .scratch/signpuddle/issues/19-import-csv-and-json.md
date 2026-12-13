# 19: Import CSV and JSON through a background job

**Goal:** Let a Collection admin upload, review and approve a batch without waiting for processing in an HTTP request.

**Blocked by:** [11: Search by symbol, sign and FSW query](11-search-symbols-signs-and-queries.md), [16: Attach media and enforce visibility on downloads](16-attach-and-serve-media.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — security- and data-integrity-critical async CSV/JSON import, validation, and leased worker recovery)

**Model tier recommendation:** astra-high

**Spec:** [Web import](../../../docs/spec.md#web-import)

## Acceptance Criteria

- [x] Accept bounded UTF-8 CSV or JSON up to 50 MB with explicit encoding. Stream privately, return 202 and a protected no-JS status link. Reject excess size before enqueue.
- [x] Lease durable jobs with retry, takeover protection and cleanup. Validate the versioned interchange fields, ordered terms, reversible CSV escaping and FSW/SWU boundaries. Show safe row errors and preview totals.
- [x] Separate create from explicit same-Collection update. Reject duplicate or foreign IDs and ignore supplied authority and file paths. Require approval of the validated digest and revision.
- [x] Recheck live admin, recent authentication and fresh authority at apply. Pause on expiry. Commit atomically with search updates and deduplicate retries without counting imports as interactive creations.

## Verification notes

Run a batch lasting over 100 seconds with a fast HTTP acknowledgement. Kill and restart a worker, replay a submission and revoke authority after approval. Verify no partial writes, unauthorized status access or duplicate Entries.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

Implemented in `3789905` and reviewed against `df79685`. Commit `73ca84e`
addresses the review findings. The [web import instructions](../../../README.md#web-import)
cover migration 015, PostgreSQL permissions, worker startup, the v1 format and
24-hour retention. The cap is 50,000 Entries per submission.

Synthetic HTTP tests exercised the exact 50 MB limit and a one-byte excess,
private owner-only status, replay, digest and revision mismatches, stale
content, session expiry, revoked Collection and Site Grants, worker takeover,
transient failures, cleanup and atomic rollback. Word and sign searches
verified publication and replacement. A Chromium test completed local
password confirmation and import with JavaScript disabled.

`npm run typecheck` and all 221 tests in `npm test -- --test-concurrency=1`
passed on Node 22.22.1 with disposable PostgreSQL 17. Two parallel suite
runs had intermittent Chromium failures in search, Fingerspeller and autosave.
The serial run passed them all. No live deployment or legacy data was used.

The separate `LONG_IMPORT=1` rehearsal on `73ca84e` returned HTTP 202
for 500 synthetic Entries in 34 ms. After SIGKILL and lease expiry, a
replacement worker held its lease across a deliberate 103-second validation
delay. A competing worker exited without taking the job. The owner reviewed
the 500 inserts, approved them and received a successful result.

## Standards

The review identified six compliance findings and two maintainability concerns.

- Enqueue and validation retry now check the locked session and current
  Collection admin level. A silent return to the form preserves idle time.
- Input storage failures remain retryable. The JSON limit measures compact
  UTF-8 Entry bytes independently of metadata order.
- Throttling and oversized forms use private localized responses. Failed
  status pages focus the error and include localized field labels.
- The session adapters share an activity type. Approval and the worker share
  a batch type that distinguishes staged and unvalidated jobs.

## Spec

The review identified three findings. An admin could lose authority while
uploading and still enqueue. The write now checks authority after the stream
finishes. An input read failure could permanently reject a valid file.
The worker now retries. Oversized approval forms and throttled submissions
now return localized 413 and 429 responses with private cache headers.
The review found no scope additions.

All eight standards findings and three spec findings were addressed.
The most significant finding on both axes was the missing authority check
between upload and enqueue.
