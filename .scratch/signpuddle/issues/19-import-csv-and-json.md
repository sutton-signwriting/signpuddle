# 19: Import CSV and JSON through a background job

**Goal:** Let a Collection admin upload, review and approve a batch without waiting for processing in an HTTP request.

**Blocked by:** [11: Search by symbol, sign and FSW query](11-search-symbols-signs-and-queries.md), [16: Attach media and enforce visibility on downloads](16-attach-and-serve-media.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Web import](../../../docs/spec.md#web-import)

## Acceptance Criteria

- [ ] Accept bounded UTF-8 CSV or JSON up to 50 MB with explicit encoding. Stream privately, return 202 and a protected no-JS status link. Reject excess size before enqueue.
- [ ] Lease durable jobs with retry, takeover protection and cleanup. Validate the versioned interchange fields, ordered terms, reversible CSV escaping and FSW/SWU boundaries. Show safe row errors and preview totals.
- [ ] Separate create from explicit same-Collection update. Reject duplicate or foreign IDs and ignore supplied authority and file paths. Require approval of the validated digest and revision.
- [ ] Recheck live admin, recent authentication and fresh authority at apply. Pause on expiry. Commit atomically with search updates and deduplicate retries without counting imports as interactive creations.

## Verification notes

Run a batch lasting over 100 seconds with a fast HTTP acknowledgement. Kill and restart a worker, replay a submission and revoke authority after approval. Verify no partial writes, unauthorized status access or duplicate Entries.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
