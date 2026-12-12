# 0008. Async Static Exports and Daily Activity Telemetry

**Status:** accepted
**Source:** `~/Office/platform-plan` Decisions 13, 14 + SignPuddle grill Q7

## Decision

Run async background jobs to atomically generate static CSV, JSON, and SignMaker dictionary/alphabet JSON exports for public collections into a dedicated directory outside the app tree for nginx to serve. Stream CSV/JSON exports for private collections on demand behind authorization. Drop legacy nightly SQLite `.db` and `.spml` rebuilds.

Push idempotent daily aggregate Activity Telemetry counts (`date`, `geographicCode`, `site`, `metric`, `count`) to `login`'s `POST /api/activity-telemetry` endpoint using a site-bound service token (mode-600 config outside git).
