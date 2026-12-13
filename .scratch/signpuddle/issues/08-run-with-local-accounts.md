# 08: Run an independent installation with local accounts

**Goal:** Let an offline operator provision a local administrator who can sign in and manage Collections without Login.

**Blocked by:** [07: Create a Collection and administer its access](07-administer-collection-access.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — security-critical local-account authentication, Argon2id, and session invalidation)

**Model tier recommendation:** astra-high

**Spec:** [Standalone mode](../../../docs/spec.md#standalone-mode)

## Acceptance Criteria

- [x] Select `AUTH_MODE=local` explicitly at boot. Keep OIDC as the Nexus default and prevent fallback during outages.
- [x] Provide operator-only account creation, password reset and disable with Argon2id and protected input. Use unique normalized names, immutable local subjects and an installation-specific issuer.
- [x] Support no-JS sign-in, logout, throttling, generic errors, default session deadlines and password confirmation for recent authentication. Reset and disable close sessions.
- [x] Use the shared Collection policy and explicit bootstrap authority. Disable Login calls, telemetry, legacy claim linkage and account sync in this mode.

## Verification notes

With outbound traffic disabled, provision two synthetic accounts, administer a private Collection, deny the other account and verify reset invalidation. Confirm a matching OIDC subject from a different issuer cannot inherit access.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- `npm run typecheck`, `npm run build && node --test test/local.test.js`, `node --test test/login.test.js test/admin.test.js` and `npm test` passed. The full suite ran 82 tests on Node 22 with disposable PostgreSQL 17 and synthetic accounts.
- Chromium with JavaScript disabled and requests restricted to the test origin created and edited a private Collection. Application fetches were blocked. An ordinary account could neither view nor administer it. Another operator required explicit recovery.
- A synthetic OIDC issuer authenticated the same subject UUID and received a different principal and no private access. Discovery failure kept OIDC active. Reset invalidated multiple sessions and retained the original grant. Disable prevented further use.
- Controlled time verified the 15-minute confirmation window and two-hour idle and eight-hour absolute deadlines. The tests also exercised normalized uniqueness, CLI-only privileges, generic failures, throttling and browser protections.
- Independent deployments need migration 007, HTTPS and the separate database grants in README.md. Live proxy and deployment checks remain with the operator. Tickets 18 and 22 must keep future claim binding and telemetry disabled in local mode.
- After review, `npm run typecheck`, targeted local-account regressions and `npm test` passed (85 tests). Checks include the account audit trail, stale confirmation during lock contention, an expired-session sign-in link, disabled administrators, emergency disable warnings and operator recovery. Use the final migration 007 and matching CLI grants.
