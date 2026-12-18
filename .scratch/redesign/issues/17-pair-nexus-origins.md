# 17: Support Login’s exact paired origins

**What to build:** Allow an operator to verify a paired registration without breaking existing production reading links.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**User stories:** [Spec 32, 39–40, 63](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 19 · In place C `7397214`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] Support the explicit HTTPS www.signpuddle.org production pairing with login.signwriting.org and test.signpuddle.org with login-test.signwriting.org. Bind literal site, client, callback, signed-out URI, secrets and isolated environments. Refuse local mode on all Nexus hosts.
- [ ] Keep the existing apex deployment usable until coordinated migration. In paired mode allow safe reading bookmarks to reach the paired host. Never alias Site Grants, transfer cookies or redirect protocol POSTs or callbacks. Refuse apex claim activation.
- [ ] Cover proxy, release validation, telemetry registration, logout listener and noindex or Access isolation. Document coordinated operator prerequisites and rollback in the existing runbook without deploying.
- [ ] Keep the paired callback at /auth/callback and post-logout return at /signed-out on the exact same HTTPS origin. For staging, scope Access credentials to the trusted issuer and preserve Basic and Bearer headers.

## Test requirements

Use startup, nginx and Nexus release tests for valid registrations, mixed hosts, redirected requests, secret isolation, literal grant scope, legacy links and private logout. Check generated configurations only.

Use synthetic data only and isolate all test services. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
