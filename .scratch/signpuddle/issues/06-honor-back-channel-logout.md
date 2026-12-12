# 06: Honor Back-Channel Logout on loopback

**Goal:** End all affected SignPuddle sessions when Login revokes an issuer session, including a remembered session continued under a later sid.

**Blocked by:** [05: Renew a writer session and confirm recent sign-in](05-renew-and-step-up-sessions.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Logout](../../../docs/spec.md#logout)

## Acceptance Criteria

- [ ] Accept form-encoded `POST /oidc/backchannel-logout` only through the registered loopback path. Block public proxy access. Never log the body.
- [ ] Match Login’s `partnerLogout` validation of RS256, logout+jwt, issuer, audience, iat within two minutes, exp, jti, sub, sid, logout event object and absent nonce.
- [ ] Order sign-in and logout by sid. Record ended tuples for ten minutes and atomically remove matching primary or additional sid sessions, credentials and grant caches. Leave unrelated subjects, clients, issuers and drafts alone.
- [ ] Return 200 for valid and duplicate deliveries, 400 for invalid input and 503 for temporary key or storage outages.

## Verification notes

Deliver signed fixtures during initial and continued authorization. Test a delayed callback, duplicate retry, key outage, wrong event, wrong client and expired token. Confirm a closed cookie can no longer open the session page.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
