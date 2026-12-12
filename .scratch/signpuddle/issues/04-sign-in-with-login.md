# 04: Sign in through the registered Login issuer

**Goal:** Let a visitor sign in with Login and return to a localized Collection under a stable identity.

**Blocked by:** [02: Browse public Collections by flag and language](02-browse-localized-collections.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — security-critical OIDC sign-in and session establishment)

**Model tier recommendation:** astra-high

**Spec:** [Registration and sign-in](../../../docs/spec.md#registration-and-sign-in)

## Acceptance Criteria

- [x] Configure the trusted HTTPS issuer, client ID, site metadata, secret, exact `/auth/callback` and `/signed-out` URIs per environment. Require discovery issuer equality.
- [x] Bind state, nonce, S256 PKCE verifier, issuer, intent and safe return path to a single-use server transaction. Send `openid profile` and `ui_locales`. Check response issuer and use `client_secret_basic`.
- [x] Enable `enableNonRepudiationChecks`, verify RS256, JWKS, issuer, audience, times, nonce, sid and applicable claims. Match UserInfo sub before opening an opaque host-only Secure HttpOnly session keyed to `(iss, sub)`.
- [x] Honor returned locale where no locale was chosen, cap access at ID token expiry, enforce default 8-hour absolute and 2-hour idle limits and provide CSRF-protected sign-out through discovered end-session.
- [x] Keep codes, tokens and secrets off browser storage and out of logs. An unavailable issuer leaves anonymous browse usable.

## Verification notes

Use two isolated issuers and synthetic browsers. Prove successful return and key rotation. Reject wrong issuer, audience, signature, nonce, PKCE, subject, callback reuse, cross-browser state and external return destinations.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck`, `node --test test/login.test.js` after building and `npm test` passed. All 29 tests ran against synthetic fixtures, with disposable PostgreSQL 17 and a non-owner web role.
- Chromium with JavaScript disabled returned to an Arabic Collection, selected pt-BR on an unprefixed visit and signed out through the discovered end-session endpoint. HTTP checks rejected foreign origins and invalid CSRF tokens.
- Two HTTPS issuers isolated identical subjects. Tests exercised signing-key rotation, concurrent callback reuse, cross-browser state, altered PKCE, invalid claims and signatures, subject mismatch, unsafe destinations, issuer outage and the token, absolute and idle deadlines.
- Operator registration and live staging checks remain in ticket 23. Remembered sessions, renewal and back-channel logout follow in tickets 05 and 06.
- After review, `npm run typecheck` and `npm test` passed all 33 tests. A request blocked on a PostgreSQL row lock until token expiry returned 401. HEAD and prefetch requests left the idle deadline unchanged. Tests also covered sign-out after local cleanup, localized storage failure, and rejection of mismatched registration settings.
