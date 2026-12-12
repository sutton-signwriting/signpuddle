# 08: Run an independent installation with local accounts

**Goal:** Let an offline operator provision a local administrator who can sign in and manage Collections without Login.

**Blocked by:** [07: Create a Collection and administer its access](07-administer-collection-access.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Standalone mode](../../../docs/spec.md#standalone-mode)

## Acceptance Criteria

- [ ] Select `AUTH_MODE=local` explicitly at boot. Keep OIDC as the Nexus default and prevent fallback during outages.
- [ ] Provide operator-only account creation, password reset and disable with Argon2id and protected input. Use unique normalized names, immutable local subjects and an installation-specific issuer.
- [ ] Support no-JS sign-in, logout, throttling, generic errors, default session deadlines and password confirmation for recent authentication. Reset and disable close sessions.
- [ ] Use the shared Collection policy and explicit bootstrap authority. Disable Login calls, telemetry, legacy claim linkage and account sync in this mode.

## Verification notes

With outbound traffic disabled, provision two synthetic accounts, administer a private Collection, deny the other account and verify reset invalidation. Confirm a matching OIDC subject from a different issuer cannot inherit access.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
