# 07: Create a Collection and administer its access

**Goal:** Let an authorized administrator create a Collection, change its visibility and delegate access to a specific account.

**Blocked by:** [03: Read Entries and convert SignWriting at explicit boundaries](03-read-and-convert-entries.md), [06: Honor Back-Channel Logout on loopback](06-honor-back-channel-logout.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Authorization](../../../docs/spec.md#authorization)

## Acceptance Criteria

- [ ] Render no-JS admin forms for metadata, geography, defaults, grants and archive. Enforce cumulative local levels, exact principal and Collection scope, CSRF, revisions, audit and last-admin protection.
- [ ] Validate subject-matched UserInfo `site_grants`, registered site or `*`, role and geographic shape. Apply exact Site Grant roles and stored geography. Bound ordinary read cache to 45 seconds and token/session deadlines.
- [ ] Allow fresh global admin to create or recover administration with an explicit audited grant. Require explicit private content access. Country and region assignments alone never unlock Collections.
- [ ] Require recent authentication for administrative changes and fresh UserInfo for privileged writes. Reauthorize on `invalid_token`, defer on outage, and recheck live session and policy under lock before commit.
- [ ] Apply access decisions to browse, counts, direct Entry and image routes. Provide a withdrawal step for downstream public files before restricted changes.

## Verification notes

Test anonymous, registered and each local level across two Collections. Exercise wrong-site, empty and malformed grants and country/region bounds. Revoke during a warm cache, change geography or log out during UserInfo and assert no stale write.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
