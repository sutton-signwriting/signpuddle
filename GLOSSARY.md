# Glossary

- **Collection (Puddle):** A named set of SignWriting entries (dictionary, literature, encyclopedia, or UI catalog), public or private, with its own language, country/region metadata, icon, and access policy.
- **Entry:** A single record in a Collection containing canonical FSW (`sign` and/or `signtext`), searchable spoken-language `terms`, free `text`, `source`, optional `detail`, author attribution, timestamps, and optional attached media.
- **FSW (Formal SignWriting in ASCII):** Canonical storage format for SignWriting signs and sign texts.
- **SWU (SignWriting in Unicode):** Unicode encoding accepted or emitted only at explicit boundaries.
- **UI Catalog:** Localized interface strings (replacing legacy `ui` puddles) served via BCP 47 URL prefixes (`/en/`, `/pt-BR/`, etc.) with graceful fallback.
- **Localized Destination:** A SignPuddle page identified by a supported UI locale, a route, its resource IDs and the query values that route accepts. The page can have different return rules for sign-in and step-up.
- **Collection Grant:** A permission (`view`, `add`, `edit`, `manage`, `admin`) scoped to a specific Collection and keyed by OIDC `sub` (owned by `signpuddle`, distinct from global/country/region grants owned by `login`).
- **Site Grant:** A `global`, `country`, or `region` grant owned by `login.signwriting.org` and read via OIDC UserInfo (short cache for reads, fresh UserInfo before privileged writes).
- **Collection Write Authorization:** The shared check that locks an existing Collection, verifies current authority and expected revisions, then rechecks the session before any change or withdrawal.
- **Activity Telemetry:** Daily aggregate counts (`date`, `geographicCode`, `site`, `metric`, `count`) pushed idempotently from `signpuddle` to `login` via site-bound service token.
- **Legacy Redirect:** Bookmark-preserving `302` (burn-in) / `301` (post-cutover) forwarding from the five `signbank.org` prefixes (`/sp20/`, `/signpuddle2.0/`, `/SignPuddle2.0/`, `/signpuddle1.6/`, `/SignPuddle1.6/`) to `signpuddle.org`.
- **Static Export:** Atomically replaced downloadable CSV/JSON (and optional offline) archive of a public Collection served by nginx outside the app tree; private collections export on demand behind auth.
- **Worker Lease:** A time-limited claim on a running import or export job. A unique token identifies the current attempt so a previous worker cannot overwrite its successor's progress or result.
