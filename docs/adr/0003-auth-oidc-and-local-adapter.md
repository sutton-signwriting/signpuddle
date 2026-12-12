# 0003. Pluggable Auth Adapter (OIDC Default + Standalone Local Mode)

**Status:** accepted
**Source:** `~/Office/platform-plan` Decisions 01, 08, 16 + SignPuddle grill Q8

## Decision

Authenticate users through a pluggable auth adapter:
- **OIDC mode (default on Nexus):** confidential OIDC client talking to `login.signwriting.org` (`login-test.signwriting.org` on staging), supporting rotating refresh tokens (mode-600 encrypted at rest, serialized via Postgres `SELECT ... FOR UPDATE`), `site_grants` via UserInfo (30–60s cache for reads, fresh UserInfo before privileged writes), native `max_age=900` step-up, Back-Channel Logout over `127.0.0.1`, and writer draft preservation across re-authentication.
- **Local mode (`AUTH_MODE=local`):** minimal built-in Argon2id local-account adapter for independent/offline installs with zero sync to `signwriting.org`.
