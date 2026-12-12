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
migrations through 005 and grant the web role the following additional permissions.

```sql
GRANT SELECT, INSERT, DELETE ON auth_transactions TO signpuddle;
GRANT SELECT, INSERT, UPDATE (locale) ON principals TO signpuddle;
GRANT SELECT, INSERT, DELETE, UPDATE (last_activity, first_activity, refresh_ciphertext,
  access_token, access_expires_at, recent_auth_time, additional_sids) ON partner_sessions TO signpuddle;
GRANT SELECT, INSERT, UPDATE (closing_at) ON partner_session_status TO signpuddle;
GRANT SELECT, INSERT, DELETE, UPDATE (expires_at) ON partner_ended_sessions TO signpuddle;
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

Use **Sign in** on a Collection. Login offers eligible writers a device
choice. The default session ends after eight hours or two hours idle.
A granted `remember_session` changes those limits to seven days and
24 hours idle. The persistent cookie expires at the original absolute
deadline. **My session** offers **Confirm recent sign-in** for a 15-minute
confirmation and **Sign out**. When access expires without renewal,
**Continue session** tries silent authorization with Login. If Login
requires interaction, choose **Sign in**.

### Back-Channel Logout

Set `PORT` and register the matching private `backchannelLogoutUri` with Login.
The listener is the same SignPuddle service used by nginx.

| Client ID | PORT | backchannelLogoutUri |
| --- | --- | --- |
| signpuddle-test | 3101 | http://127.0.0.1:3101/oidc/backchannel-logout |
| signpuddle | 3100 | http://127.0.0.1:3100/oidc/backchannel-logout |

Independent installations use their own listener port on `127.0.0.1`.
Include [deny-backchannel.conf](deploy/nginx/deny-backchannel.conf) in
every public nginx server block and run `nginx -t` before reloading.
For proxied requests overwrite Host, X-Forwarded-For and X-Forwarded-Proto.
The logout endpoint requires a direct loopback POST with the listener's
Host header and no forwarding headers. Keep form bodies out of all logs.

Login sends a signed `logout_token` as form data. A successful delivery
or retry returns 200. Invalid input returns 400. Discovery, key service
or database outages return 503 so Login can retry. SignPuddle removes
matching sessions and their stored credentials together, and blocks
delayed callbacks for the same issuer, client, subject and sid for ten
minutes. The session cleanup task purges expired records.

### Optional renewal

Only after the Login operator enables `allowRenewal: true` on this client,
set `OIDC_ALLOW_RENEWAL=true` to request `offline_access` with consent at
initial sign-in. Generate a separate random 32-byte key per instance.
Keep it stable across restarts and share it only among that instance's
workers. For example, create a new private file as the service user
in a protected directory outside the checkout.

```sh
(umask 077; set -C; node -e "console.log('PARTNER_TOKEN_KEY=' + require('node:crypto').randomBytes(32).toString('base64url'))" > /etc/signpuddle/staging/renewal.env)
```

Set `PARTNER_TOKEN_KEY_FILE` to the absolute path of this mode-600 file on
Linux. Alternatively, have systemd load the same file with `EnvironmentFile=`
to supply `PARTNER_TOKEN_KEY` directly. In that case the operator must verify
file permissions. Configure only one source. Keep the key available until
all renewable sessions and pending revocations have been retired.

Sign-out disables the handle before contacting Login. Workers retry pending
revocations on startup and after each one-minute wait, in batches of up to
50. Monitor the count of rows with a non-null `closing_at` in
`partner_session_status` without logging session or credential values.

Login tests require OpenSSL and a current Node.js LTS patch release. They
create temporary HTTPS certificates and two synthetic Login issuers.
