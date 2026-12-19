# signpuddle (`signpuddle.org` + `test.signpuddle.org`)

## Agent skills

### Issue tracker

When reading or publishing specs and tickets, use the local Markdown tracker described in `docs/agents/issue-tracker.md`.

### Coding standards

Use `CODING_STANDARDS.md` when implementing changes and reviewing judgment calls.

### Testing

Before implementing or reviewing a ticket, read `docs/agents/testing.md`. Run `/tdd` at the pre-agreed seams without waiting for confirmation. Observe a failing automated assertion before changing behavior. Keep the ticket open until every changed behavior has a passing assertion and the final ticket check passes.

### Triage labels

When triaging tickets, use the five default labels. See `docs/agents/triage-labels.md`.

### Domain docs

Before exploring, consult `GLOSSARY.md`, `docs/adr/`, and `docs/agents/domain.md`.

## Rules

- Keep grilling questions short, concrete, and one decision at a time with a recommended default. Do not re-grill platform decisions already settled in `docs/adr/`.
- Treat external reference projects as read-only.
- Legacy server backups are read-only. Never copy real user emails, records, or password hashes from `security.db` into git, `.scratch/`, or test fixtures. Use synthetic test data only.
- Never edit local Codex or Grok configuration. Reading the plugin cache is fine.
- Commit on `main`; never push without explicit approval.
- Keep documentation focused: no stray markdown outside `CODING_STANDARDS.md`, `GLOSSARY.md`, `docs/spec.md`, `docs/adr/`, `docs/agents/`, `README.md`, and `.scratch/` tickets/specs.
