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
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -c 'GRANT SELECT ON public_collections, public_entries, public_terms, public_alphabet, public_signs, public_symbols, public_media, legacy_ui TO signpuddle'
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

Install FFmpeg and util-linux (for `flock`), then run `npx playwright install chromium` once, then `npm test` with Docker
available. The tests build the service and use disposable PostgreSQL 17
containers with synthetic credentials. They cover database outage recovery,
Collection visibility, paging and localized browsing with JavaScript disabled.

Search a Collection at `/:locale/collections/:cid/search` with `q` and an
optional `page` starting at 1. Each page contains up to 12 distinct Entries.

- Word search accepts up to 256 UTF-16 code units and `mode=exact` (default),
  `prefix` or `contains`.
- Use `type=symbol&q=100` for an ISWA base. Optional filters are `fill` (0–5),
  `rotation` (0–f) and `part` (spatial by default, sequence or any).
- Use `type=sign` with one FSW sign for equality. In `mode=structural`,
  add `sequence=1`, `variants=1` or `locations=1` to constrain the pattern.
- Use `type=query&q=QS100uu490x490V5` for a complete FSW query. Structural
  and explicit queries allow 16 items including alternatives, 256 characters,
  coordinates 250–749 and variance up to 250 (default 20). Passage positions
  start at 1 and include punctuation.

The service allows 90 searches per minute per IP address and limits each
statement to 1.2 seconds. Sign searches reject more than 5,000 candidate
positions or over 150 ms of pattern evaluation. Narrow a broad query by
putting a more specific spatial constraint first.

Apply migration 010 and grant the web role access to the public views above
and, for signed-in users, the active views below. Migration 010 backfills
existing Entries. Writes refresh projections in the same transaction.
After a library upgrade, run `BEGIN` and `SELECT reindex_collection('collection-uuid')`
as schema owner for each Collection. Compare representative matches and
positions from the rebuilt views in that transaction with the still-live
results in a second connection. Use `ROLLBACK` for unexpected differences
or `COMMIT` to publish the rebuild. Readers retain access during the rebuild,
which locks the Collection and its Entries against writes.

Migration 011 adds alphabet mappings. In Collection settings, admins can
assign one character at a time using Entry IDs from that Collection, one
per line in preferred order. Leave the list empty to remove a mapping.
Only active Entries with a sign qualify. Each Collection supplies its own
alphabet independently of its dictionary terms.

Open Translate or Fingerspeller from the destination Collection. Choose
a readable dictionary for Translate and an alphabet to spell unknown words.
Review the choices before opening SignText. Spacing remains visible in the
source text. Canonical FSW uses one space between signs. Writers can append
the passage to their new Entry form and save it as a draft before publishing.

The demo Entry in Jardim has a sign and a passage. Open either preview
with FSW selected, or select SWU before pasting Unicode. Copy as SWU
provides selectable text without JavaScript. Preview never saves changes.

With JavaScript enabled, open SignMaker beside a sign field to drag symbols
onto the grid or enter a symbol key and coordinates. In SignText, use the
current sign or insert a new one. Accept each sign, then accept the passage
to update the form. Draft autosave runs on accepted changes. Only Publish
writes an Entry. The standalone Collection tools also support plain FSW
preview without signing in to a public Collection.

Open Customize from a sign to set the line and background colors, padding
and scale before downloading SVG or PNG. Open ColumnMaker from a passage
to adjust column width, height and spacing. Columns fill down the page
from left to right within 640 pixels. Oversized signs shrink to fit and
trigger a warning. Choose Print view and use the browser’s Print command.
Both tools also accept pasted FSW from the Collection page. Entry links
reload the current sign or passage and check view access on each request.

The checked-in browser bundle uses the modern TypeScript SignMaker web
components directly. See `vendor/signmaker.mjs` for the upstream revision,
local adaptations and refresh command. Normal builds need only the lockfile.
Express serves the fonts, core FSW module and symbol dimensions locally.

The schema owner needs permission to install pg_trgm. Migration 002 seeds
the ISWA inventory from the pinned font database. The anonymous web role only needs
the public views listed above above. Keep the built render-child.js alongside the
server. Rendering permits 128 symbols per field, 64 passage segments,
one million pixels and two seconds per image. FSW remains readable when
an image exceeds the limits.

## Sign in with Login

Public browsing works without Login configuration. To enable sign-in, run
migrations through 014 and grant the web role the following additional permissions.

```sql
GRANT SELECT, INSERT, DELETE ON auth_transactions TO signpuddle;
GRANT SELECT, INSERT, UPDATE (locale) ON principals TO signpuddle;
GRANT SELECT, INSERT, DELETE, UPDATE (last_activity, first_activity, refresh_ciphertext,
  access_token, access_expires_at, recent_auth_time, additional_sids) ON partner_sessions TO signpuddle;
GRANT SELECT, INSERT, UPDATE (closing_at, grant_cache) ON partner_session_status TO signpuddle;
GRANT SELECT, INSERT, DELETE, UPDATE (expires_at) ON partner_ended_sessions TO signpuddle;
GRANT SELECT ON collections, collection_grants, subdivisions, active_entries, active_terms, active_signs, active_symbols TO signpuddle;
GRANT INSERT, UPDATE (name, description, kind, icon, language, country, region,
  public_level, registered_level, policy_revision, archived_at) ON collections TO signpuddle;
GRANT INSERT, UPDATE, DELETE ON collection_grants TO signpuddle;
GRANT SELECT, INSERT, DELETE ON alphabet_mappings TO signpuddle;
GRANT UPDATE (content_revision) ON collections TO signpuddle;
GRANT INSERT ON audit_events TO signpuddle;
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

### Collection administration

An applicable global admin can choose **Create a Collection** from the
browse page. Confirm recent sign-in with Login and enter a two-letter
country code and optional full subdivision code (for example, BR and BR-SP).
Both defaults start at **None** for a private Collection. Creation grants
the creator explicit admin access. To recover administration, use the
Collection ID from its URL in the recovery form on the creation page.
Recovery requires a separate grant to yourself before private content opens.

Open **Collection settings** to edit descriptive details at manage level.
Admins can change location and access, delegate or revoke a grant using
the recipient's **Account** ID from **My session**, or archive the Collection.
Grant another account admin access before removing the last administrator.
The browser may display global admin links for up to 45 seconds after a
change. Every administrative submission checks fresh UserInfo. If Login
requests reauthorization, review the form and submit again.

The web role can append audit events. Review them as the schema owner.
The optional third argument to `createApp` can withdraw additional public
files under the same Collection lock. Throw on failure. Media and exports
are handled automatically.

### Entry media

Apply migration 012. For a read-only anonymous site grant SELECT on
`public_media` in addition to the other public views. In either authentication
mode also apply the writer grants below and run

```sql
GRANT SELECT ON public_media, media_installation TO signpuddle;
GRANT SELECT, INSERT, UPDATE ON media TO signpuddle;
GRANT UPDATE (media_generation) ON collections TO signpuddle;
```

Install util-linux for `flock` and FFmpeg with the PNG, JPEG, GIF and
MOV/MP4 demuxers and decoders.
Set `MEDIA_ROOT` to an existing, dedicated absolute directory outside
the release, owned by the instance service account. Use the same root for
the web process and reconciliation. Keep staging and production separate.
Without this setting the upload UI is disabled and visibility changes
requiring withdrawal of existing files fail closed.

Use a single local filesystem supporting hard links and advisory locks. Create `public/` under
the root and mount that media projection read-only for nginx. Allow
directory traversal and read access there (service umask 0022). Keep
`stage/`, `objects/`, `locks/` and the installation marker private. Include
[media.conf](deploy/nginx/media.conf) in the server block, adjusting
the alias for the instance mount. Apply staging Access controls to this
location too and repeat any inherited security headers there. Set
`client_max_body_size 51m` and `proxy_request_buffering off` on proxied
uploads with HTTP/1.1 upstream. Disable edge and proxy caching on
`/media/*` and Entry paths, purge previous cache entries before enabling
the routes and run `nginx -t` before reload.

Writers attach a file from the published Entry. Add access permits the
creator's first attachment at revision 1. Further attachments, replacement
and removal require edit access. Removal requires confirmation and recent
authentication. Images are limited to 10,000,000 bytes and MP4 videos to
50,000,000 bytes. The decoder also enforces resource limits including
33,554,432 pixels per frame and a 45-second timeout.

Schedule `npm run reconcile-media` with the web database role and storage
settings, and run it before serving a restored installation. It checks
SHA-256, repairs public links, withdraws obsolete paths, removes orphan
objects and expires staged files after 24 hours. Monitor nonzero exits
and restore damaged originals from a matching snapshot before retrying.
Include the hidden `.installation` marker with backups. A failed public
file switch can follow a committed write. Reload the Entry and reconcile
before retrying. Restriction and deletion abort on withdrawal failure.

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

## Independent installations with local accounts

Set `AUTH_MODE=local` and the exact independent HTTPS `SIGNPUDDLE_ORIGIN`
for the web service and the account CLI. Nexus always requires OIDC.
An unconfigured development server still supports anonymous browsing.
A Login outage never switches authentication modes.

Build and migrate through 014. The migration generates a permanent issuer
for this database. Preserve it on restore and initialize a fresh database
for each independent installation. In addition to the public views in
Local development, grant the following permissions to the web role
`signpuddle` and a separate CLI-only role `signpuddle_accounts`. Both roles
need database connection and schema usage. Keep the CLI credentials
outside the service environment.

```sql
GRANT SELECT ON collections, collection_grants, subdivisions, active_entries, active_terms, active_signs, active_symbols TO signpuddle;
GRANT INSERT, UPDATE (name, description, kind, icon, language, country, region,
  public_level, registered_level, policy_revision, archived_at) ON collections TO signpuddle;
GRANT INSERT, UPDATE, DELETE ON collection_grants TO signpuddle;
GRANT SELECT, INSERT, DELETE ON alphabet_mappings TO signpuddle;
GRANT UPDATE (content_revision) ON collections TO signpuddle;
GRANT INSERT ON audit_events TO signpuddle;
GRANT SELECT ON local_accounts, local_installation, principals TO signpuddle;
GRANT SELECT, INSERT, DELETE, UPDATE (last_activity, recent_auth_time) ON local_sessions TO signpuddle;

GRANT SELECT ON local_installation TO signpuddle_accounts;
GRANT SELECT (collection_id, principal_id, level) ON collection_grants TO signpuddle_accounts;
GRANT INSERT (issuer, subject), SELECT (id) ON principals TO signpuddle_accounts;
GRANT INSERT, SELECT (login, principal_id, revision, enabled), UPDATE (password_hash, enabled, revision)
  ON local_accounts TO signpuddle_accounts;
GRANT DELETE, SELECT (principal_id) ON local_sessions TO signpuddle_accounts;
GRANT INSERT (principal_id, revision, action) ON local_account_events TO signpuddle_accounts;
```

Run the compiled CLI from the project root with the CLI role's connection
URL. Supply a single UTF-8 password line of 1–1024 bytes through a protected
pipe. The CLI refuses terminal input and extra arguments. Keep credentials
out of shell history, database parameter logs and proxy logs.

```sh
export AUTH_MODE=local SIGNPUDDLE_ORIGIN=https://puddle.example.org
export DATABASE_URL="$ACCOUNTS_URL"
systemd-ask-password 'Administrator password' | node dist/account.js create coordinator --operator
systemd-ask-password 'Writer password' | node dist/account.js create writer
systemd-ask-password 'Replacement password' | node dist/account.js reset writer
node dist/account.js disable writer
```

Only `--operator` grants creation and recovery authority. Sign in and
choose **Create a Collection**, then confirm the password. Recovery
requires an explicit, audited Collection Grant before viewing private
content. Account names are unique after Unicode NFKC normalization,
trimming and case folding. Passwords are hashed with Argon2id. Reset and
disable close all sessions for that account. Reset preserves its UUID
and grants and leaves disabled accounts disabled. The schema owner can
review account actions in `local_account_events`, including the database
operator name, account ID and revision.

Disable works even for the only enabled administrator and warns when a
Collection needs recovery. For a planned handover, grant another account
admin access first. For emergency recovery, provision a replacement with
`--operator`, then use the Collection ID in the recovery form under
**Create a Collection**. Disabled accounts retain their grants but cannot
count as another administrator when revoking access.

Use the web role for `npm start`. Terminate HTTPS at the trusted loopback
proxy and overwrite forwarded client IP headers. Sign-in and password
confirmation share a limit of ten submissions per client IP per minute
per process. Sessions expire after two idle hours or eight hours total.
Confirmation lasts 15 minutes. Local mode makes no Login calls and has
no account sync, legacy claim binding or Activity Telemetry.

## Writing Entries

For either authentication mode migrate through 014 and grant the web role
these additional permissions. Anonymous-only installations still need just
the public views listed above.

```sql
GRANT SELECT ON iswa_symbols, case_folds TO signpuddle;
GRANT SELECT, INSERT (sign, signtext, text, source, detail, attribution, created_by, updated_by, collection_id),
  UPDATE (sign, signtext, text, source, detail, attribution,
  updated_by, updated_at, revision, deleted_at) ON entries TO signpuddle;
GRANT SELECT, INSERT, DELETE ON terms TO signpuddle;
GRANT SELECT, INSERT, UPDATE, DELETE ON drafts, draft_recoveries TO signpuddle;
```

Choose **New Entry** at add level or **Edit Entry** at edit level.
Enter FSW and one term per line. Preview leaves the saved draft alone.
**Save draft** accepts unfinished work. With JavaScript the same form
autosaves after a pause. **Cancel** leaves saved work in **My drafts**.
There is one draft per account and Entry, plus one new Entry draft per
Collection. To remove an Entry, managers must confirm recent sign-in
and then confirm deletion. Public deletions use the withdrawal hook.

Forms accept up to 128 KiB of encoded data. Unused form bindings expire
after eight days. A late submission keeps a private copy until the writer
chooses or discards it. Sign back in with the original account and open
**My drafts** to compare versions. Reopening the editor requires current
Collection access. Keep all writer routes out of shared caches.

Ordinary publication requires the Collection level. For OIDC Collections
that additionally require a Site Grant, the schema owner can set
`collections.require_site_grant` to true and increment `policy_revision`
in the same update. This checks fresh UserInfo for the exact add, edit or
manage role covering the stored location. Leave the flag false on local
installations, which cannot supply Site Grants.

## Web import

Migrate through 015 and add these permissions to the authenticated role
used by the web service and worker, alongside the Entry and session grants.

```sql
GRANT SELECT, INSERT, UPDATE ON jobs TO signpuddle;
GRANT SELECT, INSERT, DELETE ON import_inputs, import_rows TO signpuddle;
```

Run `npm run worker` from the built release as a separate supervised process
with the same instance database and authentication settings as the web
service. Each process handles one job at a time. Use `npm run worker -- --once`
for one cleanup and claim cycle. Allow multipart requests of up to 50,065,536
bytes at the proxy. Keep these routes and request bodies out of caches and logs.

Choose **Import Entries** in Collection settings. Upload a UTF-8 CSV or JSON
file of up to 50,000,000 bytes and 50,000 Entries. Select FSW or SWU explicitly.
**Create** assigns new IDs. **Replace** requires distinct active Entry UUIDs in
this Collection and replaces all editable fields, keeping existing attachments.
Only the submitting admin can open the status link. Review the sample, counts,
revision and SHA-256 digest before approving. Stale batches require a new upload.
If a session expires, sign in again as the same admin and approve again.

JSON v1 example with ordered terms

```json
{"version":1,"collection":"example","encoding":"FSW","entries":[{"sign":"L520x520S10000490x490","terms":["Flower","Flor"],"media":[]}]}
```

CSV v1 uses this exact header

```csv
version,encoding,id,legacy_sid,sign,signtext,terms,text,source,detail,attribution,created_at,updated_at,media
```

Quote cells and double embedded quotes. Use JSON arrays for terms and media,
empty cells for absent scalars and ISO UTC timestamps ending in Z. Prefix a
leading apostrophe, formula character (`=`, `+`, `-`, `@`), tab or line break
with one apostrophe. Only CSV removes this protective prefix. The worker
ignores supplied permissions, Collection identity, legacy keys, ownership,
dates and attachment descriptors. Attribution is display text. Entry limits
match the writer, including 100 terms of up to 256 characters each and 4,096
characters for their escaped lines. Keep CSV records and compact JSON Entries within
128 KiB of UTF-8 and JSON nesting within eight levels.

PostgreSQL stores private chunks transactionally with the receipt. The worker
renews a 30-second lease every five seconds and retries transient failures
after five and ten seconds. After three attempts the admin can retry from
the status page. Cleanup removes inputs and staged rows after 24 hours in a
non-running, non-queued state. This expires pending approvals and preserves
the receipt for replay. Successful batches append one `entry-import` audit
event and advance the Collection content revision once.

After building, run `LONG_IMPORT=1 node --test --test-name-pattern="killed worker" test/web-import.test.js`
to rehearse a worker crash and a validation exceeding 100 seconds on synthetic data.

## Collection exports

Migrate through 016. Every authenticated writer needs the queue grants
because the Collection trigger runs inside the writing transaction.
Apply the [offline grants](db/import-grants.sql) to the migration role.
For the authenticated web and worker role, also apply the Web import,
Entry media, session and Entry grants above.

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON exports TO signpuddle;
GRANT UPDATE (exports_enabled) ON media_installation TO signpuddle;
GRANT SELECT ON public_exports TO signpuddle;
```

A read-only anonymous instance with downloads enabled needs SELECT on
`public_exports` alongside its public views. Set the same `MEDIA_ROOT`
on the web service, worker and offline importer. Create `exports/` in that
root on the same filesystem as the staging directory. Mount only this
export projection read-only at `/var/lib/signpuddle/exports` for nginx.
Keep `export-stage/` and `export-private/` outside all nginx mounts.
Include [exports.conf](deploy/nginx/exports.conf) in the server block.
Use the service account and umask 0022 for publication. Disable proxy
and edge caching, purge any previous copies, exclude download requests
from logs, apply staging access controls and run `nginx -t` before reload.

Run the supervised `npm run worker` described above. With storage configured,
each cycle also claims up to one export. Public changes coalesce by Collection.
Managers can choose **Refresh downloads** in Collection settings. A build
uses one repeatable-read snapshot and a 30-second renewable lease. The worker
checks SHA-256 by reading each completed file back before switching the
directory pointer. Collection settings show progress, the verified file
count and any build or publication failure. The worker makes up to three
attempts.
Run `npm run reconcile-media` before serving a restored instance and daily
to verify every file, restore committed pointers, requeue damaged generations,
remove ineligible exports and clean abandoned builds and private files older
than 24 hours. Use the application for
restriction, archive and deletion so withdrawal precedes commit.

Each public Collection page links to `/exports/<collection UUID>/entries.csv`,
`entries.json` and `manifest.json`. The manifest lists the content revision,
UTC build timestamp, sizes and SHA-256 digests. Verify the downloaded files
against one manifest and retry if a publication intervened. Entry files use
the v1 interchange format above in Entry ID order. Attachment descriptors
include only the public ID, filename, MIME type, size and SHA-256 digest.

SignMaker reads `dictionary.json` for dictionaries and `alphabet.json` for
Collections with active alphabet mappings. Each feed has version 1, Collection
UUID (`collection`), `language` and an ordered `mappings` array of
`{"key":"flower","signs":["L520x520S10000490x490"]}` records. Dictionary
keys use Translate's normalized phrase keys with alternatives ordered by
Entry ID. Each alphabet comes from its own Collection's explicit character
mappings in administrator preference order. Only Entries with a sign qualify.

Private readers use the localized Collection page. Up to 200 Entries stream
directly. For larger Collections choose **Prepare download**, then **Check
download**. The worker prepares that format privately for the requesting
reader. The link expires one hour after the request. Changes to access,
policy or content invalidate the result. Every request checks the live
session and Collection access. Prepared downloads support single HTTP byte
ranges. No private SignMaker feed is published.

## Offline legacy migration

Build the release, migrate through 016 and grant the web role SELECT on
`legacy_ui`. Provision a separate database login `signpuddle_import` with
CONNECT and apply `db/import-grants.sql` as owner. Run from the release root
on Node 22.13+ or newer LTS with FFmpeg and util-linux. Load the operator
`DATABASE_URL` and instance `MEDIA_ROOT` from protected configuration. Keep
PostgreSQL statement and parameter logging disabled for this operation.
Use invented data only in development, staging, tests and ticket evidence.

Use an approved, frozen UTF-8 SQLite export in its own read-only directory
outside the checkout and separate from the media store. Finish and close the
export with no pending journal or WAL. Keep temporary space private. Never
point the importer at a live database, credential store or backup tree.
This release accepts six ordinary SQLite tables, including empty ones.
It opens the snapshot immutable and read-only. It has no PHP or XML parser.

| Table | Columns in the approved export |
| --- | --- |
| collections | sgn, name, description, kind, icon, language, country, region, public_level, registered_level |
| entries | sgn, sid, sign, signtext, text, source, detail, attribution, created_at, updated_at |
| terms | sgn, sid, ordinal, term, language |
| attachments | sgn, sid, attachment, filename, mime |
| puddleuser | puddle, user, security |
| messages | ui, locale, key, message, reviewed |

- Use positive 32-bit integers for sgn, sid, ordinal and ui. Scope sid to
  sgn and ordinal to the Entry. Supply UTC timestamps ending in Z with
  seconds and up to six fractional digits. Use NULL for absent region,
  optional Entry fields and term language. Supply canonical FSW in at
  least one of sign and signtext. Use the Collection form's approved kinds,
  icons and geography. Uncertain integer access defaults become 0/0 and
  set `collections.policy_review`.
- Each attachment has a stable text key within the Entry. Place the actual
  file beside the snapshot under `media/sgn<N>/<sid>/<filename>`. Supply
  a single filename and the MIME declared by the export. Symlinks, path
  components and invalid media are rejected. Plan for a Collection of
  metadata in memory and enough disk for media staging and changed originals.
- Export only the authorized three-column grant projection. Use literal
  `sgn<N>`, exact UTF-8 username and integer 0–5. Zero clears pending access.
  No principal, credential or active grant is created. Claim binding is
  separate. Keep user data out of logs and saved reports.
- A UI number must map to one supported locale. Use unique v1 message keys
  and integer `reviewed=1` only after human review. Full imports store
  message seeds in `legacy_catalogs` and expose only the locale map through
  `legacy_ui`. Review `SELECT ui, locale, messages FROM legacy_catalogs` in
  the protected environment before integrating translations into the
  versioned catalogs. The app never renders a seed directly.

Freeze writes during apply and reconciliation. The package command is
`signpuddle-import`. Run the following commands from a built checkout,
using a protected snapshot path in `SNAPSHOT`. Omit `--sgn 42` for a full
snapshot, including UI Catalogs.

```sh
npm run --silent signpuddle-import -- --dry-run --snapshot "$SNAPSHOT" --sgn 42
npm run --silent signpuddle-import -- --apply --snapshot "$SNAPSHOT" --sgn 42
# After interruption
npm run --silent signpuddle-import -- --resume --snapshot "$SNAPSHOT" --sgn 42
npm run --silent signpuddle-import -- --reconcile --snapshot "$SNAPSHOT" --sgn 42
```

Dry run and reconciliation use read-only PostgreSQL transactions and
temporary media validation. Apply and resume use the same durable sp20
checkpoints. A Collection commits as a unit. Valid rows from an incomplete
new Collection remain unpublished until a corrected replay succeeds. A
failed delta to a published Collection rolls back. Never infer deletion
from a missing source identity. Review conflicts and omissions before
cutover. Run `npm run reconcile-media` to clean up abandoned objects and
verify publication after failures or replacement.

Exit 1 means a command, storage or database failure. Exit 2 means rejected
or missing data. Exit 0 means the requested pass completed without those
errors. JSON reports count source, accepted, skipped and rejected records
by kind. Accepted counts describe validated changes before rollback.
`rolledBack` counts discarded Collection updates. `pending` counts current
pending grants, `verified` counts matching stored originals, and
`policyReview` counts closed policies requiring review. Quarantine lists
safe references by kind, one-based processing order and reason.
Keep the original snapshot immutable and correct a separate export.
Before cutover run full reconciliation and check missing, conflicts,
rejections, pending totals, verified checksums and policy reviews.

## Legacy claims (synthetic verification only)

On either Nexus site, **My session** links signed-in writers to the matching
Login issuer's localized `/connect-signpuddle` page. Login owns password proof,
recovery and conflict review. Connecting there does not yet activate rights
here. Login at `4d55944` has no authenticated claim feed. UserInfo, browser
input and Site Grants cannot establish ownership of a legacy username.

Migration 014 adds the binding and review records. The only caller of
`legacyClaims` is the synthetic test provider. There is no runtime switch,
browser callback, local-mode integration or live worker. Keep
`db/claim-grants.sql` in the disposable test database. Neither the web role
nor the importer needs access to the binding tables.

### Proposed Login handoff

This contract awaits agreement and testing with Login.

- Login would expose a private HTTPS feed using a dedicated, environment-bound
  service credential. SignPuddle would pull ordered pages with an opaque cursor.
  Start at the beginning for backfill. Acknowledge a page only after every
  record commits or enters review. Retry failures from the last committed
  cursor. Login must re-sign historical claims on delivery with fresh times
  and the same evidence reference.
- The synthetic provider signs one RS256 JWT per verified link with a dedicated
  key. Pin the public key, exact HTTPS issuer and single client audience per
  instance. Require type `sp20-claim+jwt`, `iss`, `aud`, UUID `sub`, `iat`,
  `exp`, maximum age two minutes, `verified: true`, `source: "sp20"`, exact
  nonblank `username` (up to 256 UTF-16 units, no NUL or unpaired surrogates)
  and stable issuer-unique `evidence` (1–128 ASCII letters, digits, hyphens or
  underscores). Send only this opaque reference to Login's proof. Keep proof
  details, credentials and email at Login.
- Call `deliver` for each envelope and `backfill` after import or resume and
  periodically to catch overlapping commits. Backfill uses previously verified
  local bindings. Each name resolves in one transaction across eligible
  Collections. Incomplete or archived Collections stay inactive. Multiple
  verified names for one principal contribute their highest imported level
  in each Collection. Exact duplicates cannot reapply a consumed row.
- Invalid deliveries and conflicts leave a digest in `claim_reviews` for
  correlation with Login. The first binding is immutable. Changed pending
  levels, local grants and prior revocations send matching rows to
  `disposition='review'`. Audit records reference the binding. Investigate
  with Login and the Collection administrator before making any corrections.
  Keep raw tokens, identities and evidence out of logs.

Run `npm run build && node --test test/legacy-claims.test.js` for the synthetic
contract. Before activation, agree on transport, key rotation, retries and
backfill with Login, verify against a Login-owned test source, and record
end-to-end staging proof for all three claim paths under ticket 24.

## Legacy bookmarks on signbank.org

Apply migration 017, rerun `db/import-grants.sql` and grant the web role
`SELECT ON legacy_entry_keys`. Replay the complete snapshot with `--apply`
and reconcile it before enabling redirects. The importer reserves source
numbers even for quarantined rows so bare Entry links stay unambiguous.
Use the configured web service with its normal
Collection, Entry, `legacy_ui` and `public_exports` read grants. The
resolver uses the validated HTTPS `SIGNPUDDLE_ORIGIN` from the login
configuration. Set up `MEDIA_ROOT` and the public export server before
routing downloads. Verify the import reconciliation and replacement
download consumers first. Keep the old job path available for rollback.

Define the upstream in nginx's http block using the production service's
loopback port, for example

```nginx
upstream signpuddle_bookmarks { server 127.0.0.1:3100; }
```

Include [bookmarks.conf](deploy/nginx/bookmarks.conf) inside the
signbank.org server before generic PHP locations. Check for conflicting
prefix locations and rewrites. Run `nginx -t` and rehearse on an isolated
host with synthetic links before activating the include. Disable query
logging at any outer proxy. Remove the include and restore the previous
routing to roll back.

The default `LEGACY_REDIRECT_STATUS=302` sends no-store. Only set
`LEGACY_REDIRECT_STATUS=301` and restart after successful burn-in and
recorded cutover approval. Keep permanent destinations working even
after rollback because browsers may cache them.

Search bookmarks accept one of `word`, `search` or `q` on `searchword.php`
with optional `mode=exact|prefix|contains`, or `query` or `q` on
`searchquery.php` for FSW queries. Both require `sgn`. Omitting the term
opens the corresponding search form. Verify these parameter names against
the read-only PHP forms before cutover. Unknown parameters, repeated keys
and ambiguous Entry numbers lead to a localized recovery page.

## Daily Activity Telemetry

Apply migration 018 before upgrading the OIDC writer. Grant the web role
permission to record contributions and a separate reporting role access to
the queue in each environment. Substitute the deployment's role names.

```sql
GRANT INSERT ON activity_events TO signpuddle;
GRANT SELECT ON activity_events TO signpuddle_activity;
GRANT SELECT, INSERT, UPDATE ON activity_reports TO signpuddle_activity;
```

Only interactive OIDC publication of a new public Entry containing a sign
contributes. The UTC creation day and Collection geography stay fixed through
edits, moves and tombstones. To correct erroneous contributions, the schema
owner can repair or remove the corresponding activity_events rows. The next
run replaces affected totals, including zero. Missing country records count
locally in missingGeography. Subdivision contributions also count in their
country. Never add the two levels together.

Register `new_signs` and the exact site with the matching Login operator
before enabling delivery. Use synthetic data only on test.signpuddle.org.
For each site generate a distinct token with `openssl rand -hex 32` directly
into a new, service-owned mode-600 file outside the checkout under umask 077.
Give Login only the lowercase SHA-256 digest of the token text without the
newline. Keep the token and authorization headers out of logs.

Install the templates and staging user override from [deploy/systemd](deploy/systemd/)
under `/etc/systemd/system/`, preserving the drop-in directory. Verify
`systemctl show signpuddle-activity@staging.service -p User` gives
`svc-signpuddle-test` before enabling staging. Production uses `svc-signpuddle`.
Check the built release under `/opt/signpuddle/<instance>` (staging or production)
and Node LTS on the service PATH. Set these variables in the mode-600 file
`/etc/signpuddle/<instance>/activity.env` outside git.

- `DATABASE_URL` connects the reporting role to this instance's database.
- `SIGNPUDDLE_ORIGIN` is https://test.signpuddle.org or https://signpuddle.org.
  The corresponding Login issuer and site are pinned as for OIDC.
- `ACTIVITY_TOKEN_FILE` is the absolute path to the dedicated hex token file.
  No browser credentials or OIDC client secrets are needed.
- For gated login-test only, set both `CF_ACCESS_CLIENT_ID` and
  `CF_ACCESS_CLIENT_SECRET` to the staging Access service credentials.
  Production rejects these settings. The sender never follows redirects.

Run `systemctl daemon-reload` and enable the staging timer with
`systemctl enable --now signpuddle-activity@staging.timer`.
Use the production instance only after staging verification. The persistent
timer runs every 15 minutes UTC, including midnight. Each run reconciles all
completed days and retries due deliveries. For a manual run use
`node dist/report-activity.js` with the same configuration. Local mode
(`AUTH_MODE=local`) skips recording and delivery.

Monitor the service journal for aggregate failure counts and nonzero exits.
Transient failures (`retry`) back off exponentially from one minute to one
day, rounded up to a timer run. Investigate `credentials` (401), `site`
(403), `invalid` (422) and `request` (including 400, 413 and 415) with
Login. After correcting the cause, requeue the affected status for this
site, for example after rotating a staging token.

```sql
UPDATE activity_reports SET status='pending', attempts=0, next_attempt=now()
WHERE site='test.signpuddle.org' AND status='credentials';
```
