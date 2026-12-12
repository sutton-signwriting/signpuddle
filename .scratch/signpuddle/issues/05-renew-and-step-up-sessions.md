# 05: Renew a writer session and confirm recent sign-in

**Goal:** Keep writers signed in within the chosen session limits and let them confirm their identity for sensitive actions.

**Blocked by:** [04: Sign in through the registered Login issuer](04-sign-in-with-login.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — security-critical rotating refresh tokens and step-up confirmation)

**Model tier recommendation:** astra-high

**Spec:** [Lifetime and renewal](../../../docs/spec.md#lifetime-and-renewal)

## Acceptance Criteria

- [x] Offer `remember_session` through Login. Use granted scope only for 7-day absolute and 24-hour idle limits and cap cookie persistence. Retain default limits otherwise.
- [x] Request `offline_access` with `prompt=consent` only for approved renewal. Encrypt refresh credentials with AES-256-GCM and a dedicated mode-600 `PARTNER_TOKEN_KEY`. Serialize exchange with `SELECT ... FOR UPDATE` and `client_secret_basic`.
- [x] Report first pending and latest activity in Unix seconds and `user_active` correctly. Store the successor atomically. Recover from missing renewal, invalid grants or lost responses by bound authorization or new sign-in as appropriate.
- [x] Expose a recent-sign-in confirmation on the session page using `max_age=900` and `maxAge: 900`. Check identity and verified auth_time again at use. Keep original limits and accumulate verified sids across continuations.
- [x] On logout immediately disable access, revoke renewal credentials and retry failed revocation without reopening the session.

## Verification notes

Use a controllable clock and concurrent requests. Check one exchange, ciphertext across restart, both idle/absolute boundaries, no background extension, missing consent, future or stale auth_time and logout during renewal.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck`, `npm run build && node --test test/login.test.js` (23 tests) and `npm test` (43 tests) passed with synthetic HTTPS issuers and disposable PostgreSQL 17 under a non-owner web role.
- A controlled clock covered scope selection, capped persistence, idle and absolute cutoffs, token expiry, silent return without idle extension and confirmation at 900 and 901 seconds. Chromium completed confirmation and logout with JavaScript disabled.
- Two fresh app instances shared stored ciphertext and made one concurrent refresh. Tests checked Basic authentication, activity reports, invalid or lost rotation responses, wrong identity, accumulated sids, key file permissions, revocation retry after app restart and logout while renewal was in flight.
- Apply migration 004 and the README grants before rollout. Operator approval, key provisioning and live Login checks remain for staging in ticket 23. Back-channel logout and administrative write authorization follow in tickets 06 and 07.
- After review, `npm run typecheck`, the focused Login suite (27 tests) and `npm test` (47 tests) passed. The review cases cover a worker losing discovery before exchange, disabled renewal with an existing credential, revocation when logout overlaps a failed exchange, and Chromium fetch polling. A successful step-up one second before absolute expiry did not extend the session.
