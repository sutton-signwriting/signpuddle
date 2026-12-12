# 21: Resolve bookmarks across all five legacy prefixes

**Goal:** Take visitors from a legacy signbank.org bookmark to one canonical localized page or a helpful recovery page.

**Blocked by:** [17: Migrate a legacy Collection with a replayable CLI](17-migrate-legacy-collections.md), [20: Publish complete exports and protect private downloads](20-publish-collection-exports.md)

**Status:** open

**Model tier recommendation:** default

**Spec:** [Legacy redirects](../../../docs/spec.md#legacy-redirects)

## Acceptance Criteria

- [ ] Route exact `/sp20/`, `/signpuddle2.0/`, `/SignPuddle2.0/`, `/signpuddle1.6/` and `/SignPuddle1.6/` GET and HEAD requests through one resolver. Leave unrelated routes untouched.
- [ ] Map ui, sgn and sid through verified imports. Cover browse, Entry, word/query search, SignMaker, SignText and public dictionary/alphabet downloads. Accept a bare sid only when unique.
- [ ] Send one-hop 302 with no-store by default. Provide a separately configured 301 mode for approved cutover. Use a fixed destination origin and allowlisted parameters.
- [ ] Return helpful non-disclosing 404s for invalid, conflicting, missing, ambiguous or restricted targets. Never forward legacy mutations or arbitrary hosts.

## Verification notes

Run a table of synthetic links across every prefix and route with both redirect modes. Check actual destinations, missing UI fallback, duplicated IDs, collision across Puddles, private targets and unrelated paths through nginx.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
