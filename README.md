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
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -c 'GRANT SELECT ON public_collections, public_entries TO signpuddle'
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

The demo Entry in Jardim has a sign and a passage. Open either preview
with FSW selected, or select SWU before pasting Unicode. Copy as SWU
provides selectable text without JavaScript. Preview never saves changes.

The schema owner needs permission to install pg_trgm. Migration 002 seeds
the ISWA inventory from the pinned font database. The anonymous web role only needs
the two public views above. Keep the built render-child.js alongside the
server. Rendering permits 128 symbols per field, 64 passage segments,
one million pixels and two seconds per image. FSW remains readable when
an image exceeds the limits.

## Sign in with Login

Public browsing works without Login configuration. To enable sign-in, run
migration 003 and grant the web role the following additional permissions.

```sql
GRANT SELECT, INSERT, DELETE ON auth_transactions TO signpuddle;
GRANT SELECT, INSERT, UPDATE (locale) ON principals TO signpuddle;
GRANT SELECT, INSERT, DELETE, UPDATE (last_activity) ON partner_sessions TO signpuddle;
```

Set `SIGNPUDDLE_ORIGIN` to the exact HTTPS origin below and supply a distinct
`OIDC_CLIENT_SECRET` in each instance's protected environment file outside
the checkout. Confirm the registration with the Login operator before use.

| SIGNPUDDLE_ORIGIN | Issuer | Client ID | Registered site |
| --- | --- | --- | --- |
| https://test.signpuddle.org | https://login-test.signwriting.org | signpuddle-test | test.signpuddle.org |
| https://signpuddle.org | https://login.signwriting.org | signpuddle | signpuddle.org |

Register exactly `<origin>/auth/callback` and `<origin>/signed-out`. Independent
installations supply `OIDC_ISSUER` (HTTPS origin), `OIDC_CLIENT_ID` and
`OIDC_SITE` (defaults to the public hostname). Serve one configured origin
per instance. Keep proxy logs free of query strings, cookies, headers and
bodies, disable database parameter logging and bypass caching on auth routes
and personalized pages.

Use **Sign in** on a Collection. **My session** shows the local account ID
and sign-out form. Access ends at the earliest token deadline, eight hours
after authentication or two hours after the last interaction. Sign in again
when access expires. This flow requests only `openid profile`.

Login tests require OpenSSL and a current Node.js LTS patch release. They
create temporary HTTPS certificates and two synthetic Login issuers.
