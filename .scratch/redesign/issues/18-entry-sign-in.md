# 18: Sign in from an Entry with a pushed request

**What to build:** Return to the selected Entry after a trusted read request, including when the visitor cancels.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** resolved

**User stories:** [Spec 32–34, 39](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 19 · In place C `7397214`

## Acceptance criteria

- [x] Give existing and new Entries a stable unique positive 1–16 digit decimal reference without a leading zero. Keep UUID links and Collection-scoped legacy IDs. Resolve the reference from the authorized Entry.
- [x] Use the discovered same-issuer `pushed_authorization_request_endpoint` and `client_secret_basic` with `signpuddle=read:N`, `response_type=code`, registered redirect, `openid profile`, `ui_locales`, nonce, state and S256 PKCE. Send only the standard client ID and returned request URI to start authorization in the browser. Use the URL once. Keep all reader content and return state local.
- [x] Request `remember_session` only for eligible device choice and `offline_access` with `prompt=consent` only for approved initial renewal. Check granted scopes. Restrict Entry context to supported Login registrations. Preserve ordinary sign-in for unpaired installations.
- [x] Bind the transaction to browser, registration, initiating session including absence and destination. Verify state and issuer even on access_denied. Validate the exchange, ID token, sid, auth_time and subject-matched UserInfo before rotating a session. Cancel returns as visitor. Reject replay, swapped sessions and expired authorization.

## Test requirements

Extend the synthetic HTTPS issuer per Login 29. Inspect the pushed body and browser URL, reject direct or foreign endpoints and duplicate callbacks. Check real redirect, consent cancellation, locale, no leaked state and no session on failure.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for security-sensitive PAR and sign-in return handling. The starting commit was `2a86316b931c81005ee65d87f25825a38b7f43eb`.
- The first HTTP assertion exposed the direct authorization parameters in the browser URL. `test/entry-login.test.js` now checks the exact pushed fields, Basic authentication, single-use authorization URL, PKCE exchange, UUID and legacy continuity, pre-existing and new Entries, a 16-digit reference, hidden and mismatched Entries, untrusted discovery, failed pushes and renewal grants.
- Callback tests exercise replay, duplicate parameters, issuer, browser, session and destination substitution, logout during UserInfo, subject mismatch and expiration. Success and cancellation reconstruct a validated reading anchor. `test/login.test.js` checks ordinary unpaired sign-in, token validation, remembered sessions, renewal and challenges.
- Chromium follows real redirects between isolated HTTPS services with JavaScript off and on in English, Brazilian Portuguese and RTL Arabic. It cancels sign-in at 390 × 844, cancels consent at 768 × 1024 and accepts at 1440 × 900. Assertions cover keyboard activation, visit bookmarks, focus, localized failure feedback, overflow, referrer isolation and session cookies.
- The first full check was stopped after review found gaps. A focused navigation run reproduced the stale Saved selection and identified assertions that needed the new Entry metadata. In `f08b081`, `test/navigation.test.js` and `test/entry-login.test.js` verify that signing in drops visit-only selections from Saved frequency links while keeping the current hit. Cancellation preserves the visitor’s selection.
- The restricted reader test grants only `SELECT (id, entry_reference)` on Entries. It verifies that a private Entry requires a current Collection Grant and that revocation stops the next push. The README records migration 024 and the minimum grant. No live issuer, registration or deployment changed.
- Denied callbacks and cancellation now check stored session IDs and closure state. Holding UserInfo past the authorization deadline verifies a 400 response, rollback and continued access with the original session. The focused Entry and navigation run passed all 32 tests.
- `/code-review` from `2a86316` through `f08b081` found no outstanding Standards or Spec issues on re-review. The Standards fixes cover persisted state, late expiry, private access, setup guidance and shared test setup. The Spec fixes cover reader permissions, Saved navigation and late-expiry verification.
- Final `npm run check:ticket -- 2a86316b931c81005ee65d87f25825a38b7f43eb` passed lint, typechecking, build and all 533 serial tests with zero failures, cancellations, skips or todos (exit 0). `git diff --check` passed.
