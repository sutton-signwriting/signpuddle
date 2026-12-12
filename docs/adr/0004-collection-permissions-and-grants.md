# 0004. Collection Permissions and Grant Boundaries

**Status:** accepted
**Source:** `~/Office/platform-plan` Decisions 05, 10, 11 + SignPuddle grill Q4

## Decision

`signpuddle` owns collection-level permissions (`view`, `add`, `edit`, `manage`, `admin`) and enforces public/private collection access. Each collection defines explicit `public_level` (anonymous) and `registered_level` (signed-in) defaults, plus per-user `collection_grants` keyed by OIDC `sub` (and pending legacy username grants bound automatically when a user claims their legacy `sp20` username in `login`). `login` global admins covering `signpuddle` act as fallback administrators; `country`/`region` admins do not automatically gain access to private collections.
