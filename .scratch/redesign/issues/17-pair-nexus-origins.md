# 17: Support Login’s exact paired origins

**What to build:** Allow an operator to verify a paired registration without breaking existing production reading links.

**Blocked by:** None (can start immediately)

**Status:** resolved

**User stories:** [Spec 32, 39–40, 63](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 19 · In place C `7397214`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] Support the explicit HTTPS www.signpuddle.org production pairing with login.signwriting.org and test.signpuddle.org with login-test.signwriting.org. Bind literal site, client, callback, signed-out URI, secrets and isolated environments. Refuse local mode on all Nexus hosts.
- [x] Keep the existing apex deployment usable until coordinated migration. In paired mode allow safe reading bookmarks to reach the paired host. Never alias Site Grants, transfer cookies or redirect protocol POSTs or callbacks. Refuse apex claim activation.
- [x] Cover proxy, release validation, telemetry registration, logout listener and noindex or Access isolation. Document coordinated operator prerequisites and rollback in the existing runbook without deploying.
- [x] Keep the paired callback at /auth/callback and post-logout return at /signed-out on the exact same HTTPS origin. For staging, scope Access credentials to the trusted issuer and preserve Basic and Bearer headers.

## Test requirements

Use startup, nginx and Nexus release tests for valid registrations, mixed hosts, redirected requests, secret isolation, literal grant scope, legacy links and private logout. Check generated configurations only.

Use synthetic data only and isolate all test services. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for security-sensitive cross-service origin pairing. The starting commit was `81aa944721e597eea8fc504db0844f39c151ab39`.
- The first startup test failed with “Invalid Login registration” for www. In `test/nexus.test.js`, startup now pins www to the distinct `signpuddle-www` audience and checks exact HTTPS destinations, mixed sites, hosts, ports and clients. The service launcher tests cover all three origins, separate database roles, storage and port overrides. `test/local.test.js` rejects Nexus hosts in local mode.
- `test/nexus-release.test.js` checks proposed client metadata and secrets offline, refuses claim activation and verifies literal www Site Grants and private logout with a synthetic issuer and restricted PostgreSQL role. An apex admin grant is denied and an apex logout audience leaves the session live. `test/nexus.test.js` exercises staging Access with Basic and Bearer authentication, a redirect and foreign discovery metadata. `test/activity.test.js` checks the site-bound telemetry registration and rejects mixed credentials.
- `test/nexus-nginx.test.js` validates generated includes using nginx and exercises GET and HEAD reading links, blocked callbacks and service requests, no cookie transfer, literal Host checks, SignBank destinations, staging noindex and optional Access. No live configuration, registration or deployment changed. The Login and ingress operators must provision the www client, grants and telemetry token together and verify independent secrets and rollback. Claim delivery stays disabled pending receiver readiness.
- Review fixes in `8efa3ac` cover legacy UI numbers, same-host visit cookies, invalid logout ports and short Login secrets. Tests isolate the reserved-site and alternate-host guards and deny an editor tool link. The first ticket run exposed a 421 in the cutover rehearsal because the synthetic listener used its loopback Host. `test/cutover.test.js` now uses that exact host for its generated configuration and verifies the freeze and rollback. A follow-up check reproduced a 302 on malformed UTF-8 with a valid UI number. In `a456e48` the shared validator receives the original query and nginx tests require 404 without a redirect.
- Final `/code-review` from `81aa944` through `a456e48` confirmed zero outstanding Standards findings and zero outstanding Spec findings. `deploy/verify-units` and `git diff --check` passed.
- Final `npm run check:ticket -- 81aa944721e597eea8fc504db0844f39c151ab39` passed lint, typechecking and all 522 serial tests with zero failures, cancellations, skips or todos (exit 0). Tests used disposable PostgreSQL, synthetic services and generated configurations.
