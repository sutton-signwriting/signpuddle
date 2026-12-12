# 07: Create a Collection and administer its access

**Goal:** Let an authorized administrator create a Collection, change its visibility and delegate access to a specific account.

**Blocked by:** [03: Read Entries and convert SignWriting at explicit boundaries](03-read-and-convert-entries.md), [06: Honor Back-Channel Logout on loopback](06-honor-back-channel-logout.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — security-critical 5-level collection RBAC, per-user grants, and step-up administration)

**Model tier recommendation:** astra-high

**Spec:** [Authorization](../../../docs/spec.md#authorization)

## Acceptance Criteria

- [x] Render no-JS admin forms for metadata, geography, defaults, grants and archive. Enforce cumulative local levels, exact principal and Collection scope, CSRF, revisions, audit and last-admin protection.
- [x] Validate subject-matched UserInfo `site_grants`, registered site or `*`, role and geographic shape. Apply exact Site Grant roles and stored geography. Bound ordinary read cache to 45 seconds and token/session deadlines.
- [x] Allow fresh global admin to create or recover administration with an explicit audited grant. Require explicit private content access. Country and region assignments alone never unlock Collections.
- [x] Require recent authentication for administrative changes and fresh UserInfo for privileged writes. Reauthorize on `invalid_token`, defer on outage, and recheck live session and policy under lock before commit.
- [x] Apply access decisions to browse, counts, direct Entry and image routes. Provide a withdrawal step for downstream public files before restricted changes.

## Verification notes

Test anonymous, registered and each local level across two Collections. Exercise wrong-site, empty and malformed grants and country/region bounds. Revoke during a warm cache, change geography or log out during UserInfo and assert no stale write.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck`, `npm run build && node --test test/policy.test.js`, `node --test test/admin.test.js` and `npm test` passed. The full suite ran 70 tests with disposable PostgreSQL 17, a non-owner web role and synthetic HTTPS issuers.
- Chromium created, published and archived a Collection in Brazilian Portuguese with JavaScript disabled. Tests covered differing default and explicit levels, two Collections, a foreign issuer, exact Site Grant roles and geography, private Entries and images, audited recovery, revision conflicts and the last admin.
- A controlled clock checked 45-second cache expiry and token expiration during withdrawal. UserInfo tests covered malformed grants, wrong subject, invalid token, outage, warm-cache revocation, geography change, local demotion and logout. Withdrawal failure kept the original policy in force.
- Apply migration 006 and the README grants before deploying. Tickets 16 and 20 must wire the withdrawal hook to their public file publishers. Live Login and nginx checks remain for staging in ticket 23.
- After review, `npm run typecheck`, `npm run build && node --test test/admin.test.js` (16 tests) and `npm test` (74 tests) passed. Regression checks cover separate confirmation and recovery actions, expiry while waiting on the Collection lock, localized oversized forms, invalid-token navigation, silent return without idle extension, and shared authorization throttling. Settings now read grants and the actor's permission in one snapshot.
