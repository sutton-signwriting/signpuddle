# 23: Deploy and smoke-test isolated Nexus staging

**Goal:** Give operators a repeatable staging release and evidence that test.signpuddle.org works with login-test.signwriting.org in isolation.

**Blocked by:** [20: Publish complete exports and protect private downloads](20-publish-collection-exports.md), [22: Deliver corrected daily Activity Telemetry](22-report-daily-activity.md)

**Status:** ready-for-human

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — deployment hardening, runtime grants, and isolated Debian 13 staging rehearsal)

**Model tier recommendation:** astra-high

**Spec:** [Nexus deployment](../../../docs/spec.md#nexus-deployment)

## Acceptance Criteria

- [ ] Provide release, migration, nginx, hardened systemd web/worker and timer configuration for both environments. Run staging as `svc-signpuddle-test` with `signpuddle_test`, separate roles, ports, credentials, files and queues.
- [ ] Gate all staging routes with Cloudflare Access and noindex. Confirm proxy header rewriting, loopback trust, inaccessible public logout listener and staging-only access to Login APIs.
- [ ] Exercise synthetic browser sign-in, renewal, step-up, logout, draft recovery, media, async exchange and telemetry. Verify restart, overlapping signing keys and healthy/unavailable/restored database checks.
- [x] Document non-secret operator checks, monitoring and a restore rehearsal including media, key custody and session invalidation. Distinguish local rehearsal evidence from live staging results.

## Verification notes

Validate nginx and units, inspect listeners and effective runtime grants, and try ungated and wrong-issuer access. Record live synthetic smoke and rollback results on Nexus. Exercise outages only on the isolated staging cluster.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

### Local rehearsal, 2026-12-13 UTC

The [Nexus runbook](../../../README.md#nexus-deployment) covers both environments.
`npm run typecheck`, `deploy/verify-units` and all 260 tests in
`npm test -- --test-concurrency=1` passed on Node 22.22.1. The tests used
synthetic fixtures and disposable services.

- nginx 1.28 passed `nginx -t`. Both rendered origins served separate
  projections. The staging assertion check denied requests missing the
  header, including static paths. With a synthetic assertion nginx applied
  noindex and nofollow, replaced forwarding headers, removed Access headers
  and cookies, and denied public logout. This bypassed the actual Tunnel.
- Two owner migration and grant passes on PostgreSQL 17, non-owner queries,
  role denials, wrong-issuer denial and HTTPS protocol checks passed.
  Chromium signed in, saved a draft, renewed following an app restart with
  overlapping synthetic signing keys, signed out in a second tab, recovered
  a late submission after sign-in, confirmed recent sign-in, published
  the draft, uploaded a PNG, approved an asynchronous import,
  verified JSON against the manifest and signed out. The synthetic HTTPS
  receiver counted only the interactive creation. The separate loopback
  health test returned 200, 503 and 200 across a disposable database outage.
- Rehearsing pg_restore uncovered an empty search path and a missing data
  dependency during FSW validation. Migration 019 and deploy/restore fixed
  both. A restored copy had zero sessions while its source retained one.
  Reconciliation recreated the missing public media and export links with
  matching bytes.

### Release verification after review

`deploy/package` built f75b65b from a clean Git archive and passed all
260 tests. SHA-256 verification passed before extracting the runtime archive
into a network-isolated Debian 13 container. The release switch, migration
through 019, runtime grants, reconciliation and empty activity run passed.
Running the packaged launcher as svc-signpuddle-test started the web listener
on 127.0.0.1:3101. PostgreSQL 17 showed separate web and worker roles on
signpuddle_test via loopback. Stopping and restarting only this disposable
database returned 200 → 503 → 200 without restarting the app. A separate
probe confirmed one-minute 503 reporting without request data.

systemd-analyze verified both sets of units and resolved the shared
hardening and staging user overrides. The container ran the launcher
directly, so live systemd enforcement remains a host check. The pinned pg
driver supported the operator password file but warned that pg 9 will
remove built-in pgpass support. Revisit this before upgrading the driver.

### Nexus verification pending

From this workspace the documented SSH hostname `nexus` did not resolve
on port 7577. Anonymous HTTPS probes returned 502 for SignPuddle staging
health and 200 for Login staging health. `npm run smoke:staging -- --check-gate`
failed to confirm Access. No credentials were sent. No remote configuration,
service, database or DNS was changed.

Keep #24 blocked. Check the actual Access policies and validated ingress,
install the staged release, inspect listeners, hardening, effective grants,
key separation and mounts. Run the interactive staging smoke and record
the restart, issuer signing transition, logout delivery, synthetic exchange,
telemetry replacement, isolated cluster recovery and rollback here. Do not
treat this local evidence as deployment acceptance.

## Standards

The review of 660abd1 against b039749 found one least-privilege issue and
three maintainability concerns. The runtime grants now limit queue updates
by column and prevent the web role from reading uploaded chunks. Denial
tests cover both roles. The instance bindings and service hardening each
have a shared source. The gate check now names an observed challenge.

## Spec

The review identified four gaps. The smoke rejects generic 401 and 403
responses, signs out in a second tab and recovers a late form submission
after signing back in. Web and worker journals provide aggregate operational
counts. Live acceptance remains blocked by the unavailable SSH target and
unconfirmed Access gate. No unrelated scope expansion was found.

Local checks also built the release from a clean Git archive and ran
`nginx -t` on both unmodified loopback configurations. An isolated Debian
container switched synthetic release directories, rejected an invalid target
and rolled back the symlink for each instance. This exercised the switch
command only. Full Nexus rollback remains pending.
