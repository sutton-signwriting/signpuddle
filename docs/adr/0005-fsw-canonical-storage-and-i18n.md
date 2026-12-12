# 0005. Canonical FSW Storage and BCP 47 Localization

**Status:** accepted
**Source:** `~/Office/platform-plan` Decision 18 + `~/Projects/sutton-signwriting` SCOPE

## Decision

Store all SignWriting signs and sign texts canonically as validated FSW in PostgreSQL; accept or emit SWU only at explicit, tested boundaries. Replace legacy `ui` puddles with standard i18n message catalogs served under BCP 47 URL prefixes (`/en/`, `/pt-BR/`, etc.) with graceful fallback, honoring the `locale` claim from `login` when signed in.
