# 06: Honor Back-Channel Logout on loopback

**Goal:** End all affected SignPuddle sessions when Login revokes an issuer session, including a remembered session continued under a later sid.

**Blocked by:** [05: Renew a writer session and confirm recent sign-in](05-renew-and-step-up-sessions.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — security-critical OIDC back-channel logout JWT validation and session revocation)

**Model tier recommendation:** astra-high

**Spec:** [Logout](../../../docs/spec.md#logout)

## Acceptance Criteria

- [x] Accept form-encoded `POST /oidc/backchannel-logout` only through the registered loopback path. Block public proxy access. Never log the body.
- [x] Match Login’s `partnerLogout` validation of RS256, logout+jwt, issuer, audience, iat within two minutes, exp, jti, sub, sid, logout event object and absent nonce.
- [x] Order sign-in and logout by sid. Record ended tuples for ten minutes and atomically remove matching primary or additional sid sessions, credentials and grant caches. Leave unrelated subjects, clients, issuers and drafts alone.
- [x] Return 200 for valid and duplicate deliveries, 400 for invalid input and 503 for temporary key or storage outages.

## Verification notes

Deliver signed fixtures during initial and continued authorization. Test a delayed callback, duplicate retry, key outage, wrong event, wrong client and expired token. Confirm a closed cookie can no longer open the session page.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck`, `npm run build && node --test test/login.test.js` (36 tests) and `npm test` (56 tests) passed using synthetic issuers and disposable PostgreSQL 17 with a non-owner web role.
- Signed deliveries covered primary and additional sids, multiple cookies, retries, isolated subjects, issuers and clients, invalid signatures and claims, the two-minute token limit, the ten-minute callback window, and logout during step-up renewal. Failed discovery, JWKS and storage calls returned 503. Retrying after recovery closed the session.
- A disposable nginx 1.28 server passed `nginx -t` with the deny include. Direct, query-string and percent-encoded public paths returned 404 while a control path reached the test handler. The app rejected forwarded requests and the wrong listener port.
- Migration 005 and the README grants are required. Include the deny rule in each public server and confirm the registered ports and delivery with Login at staging in ticket 23. Credentials live on the deleted session row. Ticket 07 adds the Site Grant cache and ticket 09 adds principal-owned drafts.
- After review, typechecking, all 36 Login tests and all 56 suite tests passed again. A separate synthetic check ran migrations twice and delivered a signed logout through a client with a custom JWKS transport. The auth response test now requires `private, no-store`.
