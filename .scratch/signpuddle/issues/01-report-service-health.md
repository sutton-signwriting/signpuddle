# 01: Report service and database health

**Goal:** Give Nexus a reliable way to tell whether this SignPuddle instance can answer requests using its own database.

**Blocked by:** None (can start immediately)

**Status:** open

**Model tier recommendation:** quick

**Spec:** [Service boundaries](../../../docs/spec.md#service-boundaries)

## Acceptance Criteria

- [ ] Build and start an Express service in TypeScript on Node.js LTS with configurable port and native PostgreSQL connection. Bind to 127.0.0.1 and trust only that proxy address.
- [ ] Ping PostgreSQL for each `GET /healthz`. Return 200 with `{"status":"ok"}` or 503 with `{"status":"unavailable"}`. Recover on the next successful check.
- [ ] Document local build, start, typecheck and test commands in README.md. Keep credentials and diagnostic details out of responses.

## Verification notes

Exercise HTTP against disposable PostgreSQL while healthy, stopped and restored. Assert exact responses and loopback binding. Check failure output for connection details.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
