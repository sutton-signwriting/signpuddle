# 34: Receive and acknowledge Login Account Claims

**What to build:** Allow Login to deliver one committed Account Claim to SignPuddle and verify its exact receipt.

**Blocked by:** [17: Support Login’s exact paired origins](17-pair-nexus-origins.md), [33: Transfer still-owned Entries on a claim](33-transfer-claimed-entries.md)

**Status:** ready-for-agent

**User stories:** [Spec 57, 59–63](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 08 · Restored rights, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] Replace the synthetic-only envelope with Login 33. Accept bounded raw application/jwt on HTTPS POST /account-claims only at the configured paired origin. Keep the service gated separately, no redirects, browser sessions or local adapter. Use restricted privileges and redact all proof material.
- [ ] Verify `alg=RS256`, `typ=account-claim+jwt` and `kid` via trusted discovery and rotating JWKS before duplicate lookup. Require exact `iss`, single string `aud` equal to the paired HTTPS origin plus `/account-claims`, and the registered `client_id`.
- [ ] Require UUID `sub` and `claim_id`, `source=sp20`, nonempty exact `legacy_username` preserving case, spaces and Unicode, and integer seconds with `iat ≤ now < exp` and `exp = iat + 60`. Reject extra payload fields, NUL and unpaired surrogates.
- [ ] Bind (iss, claim_id) to subject, source and exact name and enforce unique (iss, source, name) transactionally with all effects. Conflict returns 409. A matching repeat only acknowledges. Failure or rollback never returns a receipt.
- [ ] After commit only, return 204 and SignPuddle-Claim-Receipt as unpadded base64url HMAC-SHA256 using the UTF-8 client secret on the ASCII prefix `account-claim-accepted:` immediately followed by the exact compact token. Recompute for each fresh retry.

## Test requirements

Use independent HTTPS signing and HMAC oracles matching Login 33. Test both paired configurations, malformed media, changed bytes, bad claims, array audience, stale repeats, overlapping keys, simultaneous conflicts, database outage and rollback. Observe grants and ownership after the response.

Use synthetic data only and isolate all test services. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for cross-service JWT/JWKS verification, HMAC receipt signing, and transactional claim binding. Starting commit `9f668a262b6e0afc798d065cf2db7161eb2470cf`.
- The first failing nginx assertion saw 200 from the browser upstream on the disabled service path. The first paired HTTPS request saw 404 before the receiver was implemented. `test/nexus-nginx.test.js` checks default denial, exact staging admission, suppressed credentials, the browser gate, noindex, freeze, plaintext denial, apex isolation and www delivery. `test/nexus.test.js` and `test/nexus-release.test.js` check dedicated ports, database roles and denied access across environments and services.
- `test/account-claims.test.js` uses isolated HTTPS issuers, independent RSA signing and a Web Crypto HMAC oracle for both paired origins. It checks the exact Unicode name, no session, media and size limits, changed bytes, signature, header, payload and clock boundaries, expired repeats, fresh receipts after restart, discovery failure, foreign JWKS, overlapping keys and retirement. An alternate encoding of the final signature byte initially received 204. Canonical base64url checks now reject it.
- Simultaneous conflicts on either unique key produce one committed principal, one binding and one 409. A deferred commit failure and a forced database outage give no receipt. Invalid repeats still fail before storage. `test/legacy-claims.test.js` delivers signed requests through the receiver and checks grant and Entry effects, audits, rollback, retry, later revocation and reassignment through independent connections, CLI imports and localized Chromium workflows.
