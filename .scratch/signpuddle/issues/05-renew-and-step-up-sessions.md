# 05: Renew a writer session and confirm recent sign-in

**Goal:** Keep writers signed in within the chosen session limits and let them confirm their identity for sensitive actions.

**Blocked by:** [04: Sign in through the registered Login issuer](04-sign-in-with-login.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Lifetime and renewal](../../../docs/spec.md#lifetime-and-renewal)

## Acceptance Criteria

- [ ] Offer `remember_session` through Login. Use granted scope only for 7-day absolute and 24-hour idle limits and cap cookie persistence. Retain default limits otherwise.
- [ ] Request `offline_access` with `prompt=consent` only for approved renewal. Encrypt refresh credentials with AES-256-GCM and a dedicated mode-600 `PARTNER_TOKEN_KEY`. Serialize exchange with `SELECT ... FOR UPDATE` and `client_secret_basic`.
- [ ] Report first pending and latest activity in Unix seconds and `user_active` correctly. Store the successor atomically. Recover from missing renewal, invalid grants or lost responses by bound authorization or new sign-in as appropriate.
- [ ] Expose a recent-sign-in confirmation on the session page using `max_age=900` and `maxAge: 900`. Check identity and verified auth_time again at use. Keep original limits and accumulate verified sids across continuations.
- [ ] On logout immediately disable access, revoke renewal credentials and retry failed revocation without reopening the session.

## Verification notes

Use a controllable clock and concurrent requests. Check one exchange, ciphertext across restart, both idle/absolute boundaries, no background extension, missing consent, future or stale auth_time and logout during renewal.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
