# 22: Deliver corrected daily Activity Telemetry

**Goal:** Let Login’s map receive repeatable country and subdivision totals without learning who wrote a sign.

**Blocked by:** [09: Resume a draft and publish an Entry](09-resume-and-publish-drafts.md)

**Status:** open

**Model tier recommendation:** default

**Spec:** [Activity Telemetry](../../../docs/spec.md#activity-telemetry)

## Acceptance Criteria

- [ ] Record one eligible `new_signs` contribution per interactive public Entry creation in the write transaction. Exclude retries, edits, drafts and bulk data. Use stored geography and UTC calendar days.
- [ ] Schedule durable daily reports with subdivision-inclusive country counts, missed-day replay and correction to zero. Serialize per key and protect newer generations from old acknowledgements.
- [ ] Send exactly `date`, `geographicCode`, `site`, `metric`, `count` over HTTPS to `POST /api/activity-telemetry` with JSON and a mode-600 site-bound Bearer token. Use an agreed metric and exact nonnegative integer numbers.
- [ ] Accept 204, retry transient failures with backoff and surface 401, 403 and 422 separately. Keep identities, secrets and raw data out of reports and logs. Disable in local mode.

## Verification notes

Use a synthetic Login receiver to check UTC boundaries, missing geography, subdivision rollup and duplicates. Lose a response, replay, correct to zero and inspect the final key set. Test wrong token, wrong site and invalid fields.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
