# 0001. Runtime, PostgreSQL, and systemd Isolation

**Status:** accepted
**Source:** `~/Office/platform-plan` Decision 07 + Nexus guardrails

## Decision

Build `signpuddle` on Node.js LTS (TypeScript), Express, and native Debian PostgreSQL, running as isolated `systemd` services (`svc-signpuddle`, `svc-signpuddle-test`) behind nginx on `127.0.0.1` (`trust proxy` strictly `127.0.0.1`). Zero shared DBs, cookies, signing keys, or OAuth secrets between production (`signpuddle.org`) and staging (`test.signpuddle.org`). Expose `/healthz` (app + DB ping, no secrets).
