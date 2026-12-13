# 22: Deliver corrected daily Activity Telemetry

**Goal:** Let Login’s map receive repeatable country and subdivision totals without learning who wrote a sign.

**Blocked by:** [09: Resume a draft and publish an Entry](09-resume-and-publish-drafts.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default profile)

**Model tier recommendation:** default

**Spec:** [Activity Telemetry](../../../docs/spec.md#activity-telemetry)

## Acceptance Criteria

- [x] Record one eligible `new_signs` contribution per interactive public Entry creation in the write transaction. Exclude retries, edits, drafts and bulk data. Use stored geography and UTC calendar days.
- [x] Schedule durable daily reports with subdivision-inclusive country counts, missed-day replay and correction to zero. Serialize per key and protect newer generations from old acknowledgements.
- [x] Send exactly `date`, `geographicCode`, `site`, `metric`, `count` over HTTPS to `POST /api/activity-telemetry` with JSON and a mode-600 site-bound Bearer token. Use an agreed metric and exact nonnegative integer numbers.
- [x] Accept 204, retry transient failures with backoff and surface 401, 403 and 422 separately. Keep identities, secrets and raw data out of reports and logs. Disable in local mode.

## Verification notes

Use a synthetic Login receiver to check UTC boundaries, missing geography, subdivision rollup and duplicates. Lose a response, replay, correct to zero and inspect the final key set. Test wrong token, wrong site and invalid fields.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck` passed. All 254 tests passed with `npm test -- --test-concurrency=1` on Node 22 and disposable PostgreSQL 17. Concurrent runs had intermittent browser navigation failures including Chromium ERR_NETWORK_CHANGED.
- A synthetic HTTPS receiver verified UTC rollover, recorded geography, duplicate submissions, edits, passage-only exclusion, missed days, missing geography, subdivision totals, lost acknowledgements, zero corrections, delayed 204s, backoff and distinct credential, site, field and request errors. Local mode skipped the reporting command.
- `systemd-analyze verify` accepted the staging and production services and timer. Apply migration 018 and README grants, register new_signs and provision separate service tokens before enabling delivery. Live staging Access and Login verification remain in ticket 23.
