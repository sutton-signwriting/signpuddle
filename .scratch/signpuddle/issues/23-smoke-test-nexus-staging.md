# 23: Deploy and smoke-test isolated Nexus staging

**Goal:** Give operators a repeatable staging release and evidence that test.signpuddle.org works with login-test.signwriting.org in isolation.

**Blocked by:** [20: Publish complete exports and protect private downloads](20-publish-collection-exports.md), [22: Deliver corrected daily Activity Telemetry](22-report-daily-activity.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Nexus deployment](../../../docs/spec.md#nexus-deployment)

## Acceptance Criteria

- [ ] Provide release, migration, nginx, hardened systemd web/worker and timer configuration for both environments. Run staging as `svc-signpuddle-test` with `signpuddle_test`, separate roles, ports, credentials, files and queues.
- [ ] Gate all staging routes with Cloudflare Access and noindex. Confirm proxy header rewriting, loopback trust, inaccessible public logout listener and staging-only access to Login APIs.
- [ ] Exercise synthetic browser sign-in, renewal, step-up, logout, draft recovery, media, async exchange and telemetry. Verify restart, overlapping signing keys and healthy/unavailable/restored database checks.
- [ ] Document non-secret operator checks, monitoring and a restore rehearsal including media, key custody and session invalidation. Distinguish local rehearsal evidence from live staging results.

## Verification notes

Validate nginx and units, inspect listeners and effective runtime grants, and try ungated and wrong-issuer access. Record live synthetic smoke and rollback results on Nexus. Exercise outages only on the isolated staging cluster.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
