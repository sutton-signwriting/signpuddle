# 04: Sign in through the registered Login issuer

**Goal:** Let a visitor sign in with Login and return to a localized Collection under a stable identity.

**Blocked by:** [02: Browse public Collections by flag and language](02-browse-localized-collections.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Registration and sign-in](../../../docs/spec.md#registration-and-sign-in)

## Acceptance Criteria

- [ ] Configure the trusted HTTPS issuer, client ID, site metadata, secret, exact `/auth/callback` and `/signed-out` URIs per environment. Require discovery issuer equality.
- [ ] Bind state, nonce, S256 PKCE verifier, issuer, intent and safe return path to a single-use server transaction. Send `openid profile` and `ui_locales`. Check response issuer and use `client_secret_basic`.
- [ ] Enable `enableNonRepudiationChecks`, verify RS256, JWKS, issuer, audience, times, nonce, sid and applicable claims. Match UserInfo sub before opening an opaque host-only Secure HttpOnly session keyed to `(iss, sub)`.
- [ ] Honor returned locale where no locale was chosen, cap access at ID token expiry, enforce default 8-hour absolute and 2-hour idle limits and provide CSRF-protected sign-out through discovered end-session.
- [ ] Keep codes, tokens and secrets off browser storage and out of logs. An unavailable issuer leaves anonymous browse usable.

## Verification notes

Use two isolated issuers and synthetic browsers. Prove successful return and key rotation. Reject wrong issuer, audience, signature, nonce, PKCE, subject, callback reuse, cross-browser state and external return destinations.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
