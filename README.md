# SignPuddle (`signpuddle.org` + `test.signpuddle.org`)

Clean TypeScript/Node.js + PostgreSQL rewrite of legacy PHP SignPuddle 2.0 (`signbank.org/sp20`), backed by `login.signwriting.org` (OIDC) and Formal SignWriting libraries (`@sutton-signwriting/core`, `@sutton-signwriting/font-db`, `sgnw-components`, `signmaker`).

- Platform-wide decisions live in `~/Office/platform-plan` and are recorded locally in `docs/adr/`.
- Domain vocabulary lives in `GLOSSARY.md`.
- Public staging target: `test.signpuddle.org` (paired with `login-test.signwriting.org` on Nexus).

## Local development

Use an LTS release of Node.js (22, 24, or 26) and a local PostgreSQL instance.
Create a database and login role for SignPuddle, then provide that role's
connection URL in `DATABASE_URL`. Set `OWNER_URL` to the separate schema
owner connection URL. Run from the project root and keep `views/`, `public/`,
`db/` and `vendor/` alongside the build. The migration loads the pinned
Debian iso-codes 4.18.0 references from `vendor/iso-codes`.

```sh
npm ci
npm run typecheck
npm run build
DATABASE_URL="$OWNER_URL" npm run migrate
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -c 'GRANT SELECT ON public_collections TO signpuddle'
# Optional synthetic Collections for a fresh local database only
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -f db/demo.sql
DATABASE_URL='postgresql://signpuddle:local-password@127.0.0.1:5432/signpuddle' PORT=3000 npm start
```

The service listens on `127.0.0.1`. `PORT` defaults to `3000`. Run
`curl -i http://127.0.0.1:3000/healthz` to check that the service can query
its configured database.

Visit `/` for browser language negotiation or open `/en/`, `/pt/`,
`/pt-BR/` or `/ar/` directly. The demo uses synthetic legacy UI ID 7
for Brazilian Portuguese. Change UI Catalog messages in `src/catalogs/v1/`
and rebuild.

Run `npx playwright install chromium` once, then `npm test` with Docker
available. The tests build the service and use disposable PostgreSQL 17
containers with synthetic credentials. They cover database outage recovery,
Collection visibility, paging and localized browsing with JavaScript disabled.
