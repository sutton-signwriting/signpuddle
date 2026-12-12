# 0007. Legacy sp20 Import and Bookmark Redirects

**Status:** accepted
**Source:** `~/Office/platform-plan` Decisions 04, 15, 17 + SignPuddle grill Q6

## Decision

Provide an idempotent CLI importer (`signpuddle-import`) for legacy `sp20` collections, entries (preserving numeric legacy `sgn` and `sid` identifiers), terms, media, and pending `puddleuser` grants, plus async web CSV/JSON import for collection admins (within Cloudflare's 100s timeout). Never commit real `security.db` user data or hashes into git or fixtures.

Support bookmark-preserving redirects across all five legacy `signbank.org` prefixes (`/sp20/`, `/signpuddle2.0/`, `/SignPuddle2.0/`, `/signpuddle1.6/`, `/SignPuddle1.6/`) mapping `ui`, `sgn`, and `sid` parameters (`302` during burn-in, configurable to `301` post-cutover, with a helpful 404 for missing/ambiguous targets).
