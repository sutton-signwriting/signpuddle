# 21: Resolve bookmarks across all five legacy prefixes

**Goal:** Take visitors from a legacy signbank.org bookmark to one canonical localized page or a helpful recovery page.

**Blocked by:** [17: Migrate a legacy Collection with a replayable CLI](17-migrate-legacy-collections.md), [20: Publish complete exports and protect private downloads](20-publish-collection-exports.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default profile)

**Model tier recommendation:** default

**Spec:** [Legacy redirects](../../../docs/spec.md#legacy-redirects)

## Acceptance Criteria

- [x] Route exact `/sp20/`, `/signpuddle2.0/`, `/SignPuddle2.0/`, `/signpuddle1.6/` and `/SignPuddle1.6/` GET and HEAD requests through one resolver. Leave unrelated routes untouched.
- [x] Map ui, sgn and sid through verified imports. Cover browse, Entry, word/query search, SignMaker, SignText and public dictionary/alphabet downloads. Accept a bare sid only when unique.
- [x] Send one-hop 302 with no-store by default. Provide a separately configured 301 mode for approved cutover. Use a fixed destination origin and allowlisted parameters.
- [x] Return helpful non-disclosing 404s for invalid, conflicting, missing, ambiguous or restricted targets. Never forward legacy mutations or arbitrary hosts.

## Verification notes

Run a table of synthetic links across every prefix and route with both redirect modes. Check actual destinations, missing UI fallback, duplicated IDs, collision across Puddles, private targets and unrelated paths through nginx.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

Implemented in `3f76461` and reviewed against `8518693`. Follow-up
`28b3949` covers the review fixes. Typechecking passed. All 244 tests
passed with no skips, including 20 focused bookmark and import tests.

The synthetic nginx matrix checked 200 responses across five prefixes,
ten destinations, GET and HEAD, and 302 and 301 modes. The tests also
fetched canonical pages and generated JSON, exercised CLI import and
reconciliation, and checked restricted, quarantined, tombstoned and
conflicting targets. No live routing or cutover settings changed.

## Standards

Four findings and two suggestions were addressed. Quarantined source
numbers now prevent false matches. Recovery pages have a restrictive
content policy, nginx replaces forwarding headers, and the deployment
example uses port 3100. Browse and redirects share UI mapping. Fixture
cleanup removes only the inserted collision.

## Spec

Of three findings, the fixes limit resolution to the legacy host and
reject conflicting Entry IDs on browse routes. nginx rejects mutations
with 405. Search translation passes synthetic tests against the canonical
forms. Access to the read-only PHP backup was denied, so confirm the
documented legacy search aliases and modes before cutover.
