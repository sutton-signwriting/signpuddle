# SignPuddle (`signpuddle.org` + `test.signpuddle.org`)

Clean TypeScript/Node.js + PostgreSQL rewrite of legacy PHP SignPuddle 2.0 (`signbank.org/sp20`), backed by `login.signwriting.org` (OIDC) and Formal SignWriting libraries (`@sutton-signwriting/core`, `@sutton-signwriting/font-db`, `sgnw-components`, `signmaker`).

- Platform decisions are recorded in `docs/adr/`.
- Domain vocabulary lives in `GLOSSARY.md`.
- Public staging target: `test.signpuddle.org` (paired with `login-test.signwriting.org` on Nexus).

For a release, follow [Nexus deployment](#nexus-deployment). Use the separate
[production cutover](#production-cutover) procedure for the legacy switch.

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
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -c 'GRANT SELECT, INSERT, DELETE, UPDATE (entries) ON visit_bookmarks TO signpuddle'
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
The suite runs one file at a time to avoid intermittent Chromium navigation
failures during Docker network changes. For ticket verification, see
[the testing guide](docs/agents/testing.md).

Visitors can save up to 100 public Entries for this browser visit. Use
`list=saved` on a Collection or search to filter the results. The opaque
session cookie has no persistent expiry. The server expires the visit after
24 hours and removes expired records when creating another visit. An
unclean PostgreSQL shutdown also clears this unlogged table. Sign-in leaves
the visit separate from the account.

Signed-in readers can use **Save to account** on an Entry or preview.
**Saved** follows the account across sessions and devices. Only readable
Entries appear. Removing an account save leaves visit bookmarks unchanged.
Use `list=mine` to filter by current Entry ownership. For OIDC and local
installations, migrate through 030 and grant the web role SELECT on
`active_entry_owners` and SELECT, INSERT and DELETE on `saved_entries`.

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
migrations through 039 and grant the web role the following additional permissions.

```sql
GRANT SELECT, INSERT, DELETE ON auth_transactions, partner_choices TO signpuddle;
GRANT SELECT, INSERT, DELETE, UPDATE (state_digest, channel, expires_at) ON login_windows TO signpuddle;
GRANT SELECT (id, entry_reference) ON entries TO signpuddle;
GRANT SELECT, INSERT, UPDATE (locale) ON principals TO signpuddle;
GRANT SELECT, INSERT, DELETE, UPDATE (last_activity, first_activity, refresh_ciphertext,
  access_token, access_expires_at, recent_auth_time, authorization_revision, additional_sids,
  save_entry, save_path, save_confirmation, save_expires_at) ON partner_sessions TO signpuddle;
GRANT SELECT, INSERT, UPDATE (closing_at, grant_cache) ON partner_session_status TO signpuddle;
GRANT SELECT, INSERT, DELETE, UPDATE (expires_at) ON partner_ended_sessions TO signpuddle;
GRANT SELECT, INSERT, DELETE ON saved_entries TO signpuddle;
GRANT SELECT ON collections, collection_grants, subdivisions, active_entries, active_terms,
  active_signs, active_symbols, active_entry_owners TO signpuddle;
GRANT INSERT, UPDATE (name, description, kind, icon, language, country, region,
  public_level, registered_level, policy_revision, archived_at) ON collections TO signpuddle;
GRANT INSERT, UPDATE, DELETE ON collection_grants TO signpuddle;
GRANT SELECT, INSERT, DELETE ON grant_reviews, collection_settings_forms TO signpuddle;
GRANT SELECT, INSERT, UPDATE (fields), DELETE ON collection_creation_forms TO signpuddle;
GRANT SELECT (collection_id, owner_id, deleted_at) ON entries TO signpuddle;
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
| https://www.signpuddle.org | https://login.signwriting.org | signpuddle-www | www.signpuddle.org |

Register exactly `<origin>/auth/callback` and `<origin>/signed-out`. Independent
installations supply `OIDC_ISSUER` (HTTPS origin), `OIDC_CLIENT_ID` and
`OIDC_SITE` (defaults to the public hostname). Serve one configured origin
per instance. Keep proxy logs free of query strings, cookies, headers and
bodies, disable database parameter logging and bypass caching on auth routes
and personalized pages.

Use **Sign in** on a Collection or Entry. For the three registrations above,
Login must advertise a same-origin pushed authorization request endpoint.
SignPuddle sends Login the read or save action and decimal Entry number.
Reading state stays on SignPuddle. A failed push stops sign-in. Independent
OIDC registrations keep ordinary sign-in without Entry context.

On those three sites, the Entry stays open while Login runs in a separate
window. **Keep reading** dismisses the attempt. **Use this tab** starts
again in the reader. If the window is blocked or JavaScript or BroadcastChannel
is unavailable, the link opens in this tab. Only the active window can
complete sign-in. If the reader has closed, follow **Return to Entry**.

**Sign in to save** returns to the Entry for a separate **Save to account**
confirmation. This choice expires after five minutes. **Start again** opens
a new five-minute window without saving or signing in again. The Login
authorization request has its own ten-minute limit.

Login offers eligible readers and writers a device choice. The default
session ends after eight hours or two hours idle.
A granted `remember_session` changes those limits to seven days and
24 hours idle. The persistent cookie expires at the original absolute
deadline. **My session** offers **Confirm recent sign-in** for a 15-minute
confirmation and **Sign out**. When access expires without renewal,
**Continue session** tries silent authorization with Login. If Login
requires interaction, choose **Sign in**. The session controls keep the
selected interface language through confirmation and sign-out. On the
Nexus hosts, **My account** and **Linked identities** open at the
configured Login issuer. Local installations use their own password
forms and omit these links.

### Collection administration

A global administrator for this site or an independent local operator can
choose **Create a Collection** from the directory. Confirm recent sign-in
and enter a two-letter country code and an optional matching subdivision
code (for example, BR and BR-SP). Both access levels start at **None** for
a private Collection. Creation grants the creator explicit Admin access.

To recover administration, choose **Recover administration by ID**. Enter
the Collection ID from its URL. Check the ID again before granting yourself
Admin access. Private details stay hidden until the grant succeeds. Recovery
cannot reopen archived Collections. Both actions record the grant and actor
in the audit log.

If sign-in needs renewal, confirm the action again when you return.
SignPuddle keeps the last interrupted creation form in the same browser
session until creation succeeds or the session is deleted.

Open **Collection settings** to edit descriptive details at manage level.
Admins can choose **Review access** to compare the current and proposed
country, region and defaults. **Edit access** returns to the proposed
values without relying on browser history. Choose **None** for both levels to make a
Collection private. **Review archive** opens a separate confirmation.
Restriction and archive withdraw public media and Static Exports before
the policy commits. Migration 036 keeps pending reviews and interrupted
settings forms private to the submitting session. After renewed sign-in,
check the details and submit again. If settings report a media problem
after public access was saved, the policy is already in force. Check
media reconciliation before retrying.

Confirm recent sign-in and open **Members** to inspect a Collection Grant and the
defaults that apply. Choose a member or use **Add person** with the exact **Global Account UUID**
from the recipient’s **My session** page. Independent local installations
use the **Local account ID**. Exact ID lookup works for accounts already
known to this installation and issuer even when Partner Lookup is off or
unavailable. Local mode makes no Partner Lookup requests.

Partner Lookup is **off by default**. After applying migration 039 and the
web role grants above, obtain separate Login approval (`allowPartnerLookup`)
for the confidential client in that environment. Only then set
`OIDC_PARTNER_LOOKUP=true` in the web service environment and restart it.
Use the exact staging pair (`test.signpuddle.org` and
`login-test.signwriting.org`) or the production pair (`www.signpuddle.org`
and `login.signwriting.org`). The apex production registration stays disabled.
Keep staging Access credentials and OIDC secrets separate.

With lookup enabled, search by complete shared name or active Community
Handle. Prefix a handle with `@` to exclude name matches. Login returns
up to ten accounts. Compare UUIDs and select one within five minutes.
Selection can create an identity reference for a first-time visitor.
SignPuddle keeps no copy of the name, handle or returned Site Grants.
**Site privileges in Login** opens the paired Login, where separate
permissions apply. Only a successful inspection can show that no Site
Grants apply. Login shares a quota of 30 lookups per actor and 300 per
client per minute across searches and inspections. Follow the displayed
wait time when throttled.

Choose a new level or **Revoke**, then select **Review grant**. Check the
person and Collection, compare effective access and choose **Confirm grant
change** or **Cancel**. A public Collection can still allow access through
its defaults. Entry Owners with View can still edit their own Entries.

Your own grant is read-only. If you are the only Admin, grant another
person Admin first and ask them to change your access. SignPuddle keeps
the proposal in your session through renewed sign-in. Review it again
before confirming. If access changed, review the latest levels first.

The browser may display global admin links for up to 45 seconds after a
change. SignPuddle checks fresh UserInfo before applying the change in
OIDC mode.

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
the alias for the instance mount. Apply any staging Access policy to this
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

On Nexus, `deploy/start` sets `PORT` from `SIGNPUDDLE_PORT`. Register the matching private `backchannelLogoutUri` with Login.
The listener is the same SignPuddle service used by nginx.

| Client ID | PORT | backchannelLogoutUri |
| --- | --- | --- |
| signpuddle-test | 3201 | http://127.0.0.1:3201/oidc/backchannel-logout |
| signpuddle-www | 3200 | http://127.0.0.1:3200/oidc/backchannel-logout |
| signpuddle | 3200 | http://127.0.0.1:3200/oidc/backchannel-logout |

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
(umask 077; set -C; node -e "console.log('PARTNER_TOKEN_KEY=' + require('node:crypto').randomBytes(32).toString('base64url'))" > /etc/nexus-apps/signpuddle-test-renewal.env)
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

Build and migrate through 036. Migration 007 generates a permanent issuer
for this database. Preserve it on restore and initialize a fresh database
for each independent installation. In addition to the public views in
Local development, grant the following permissions to the web role
`signpuddle` and a separate CLI-only role `signpuddle_accounts`. Both roles
need database connection and schema usage. Keep the CLI credentials
outside the service environment.

```sql
GRANT SELECT, INSERT, DELETE ON saved_entries TO signpuddle;
GRANT SELECT ON collections, collection_grants, subdivisions, active_entries, active_terms,
  active_signs, active_symbols, active_entry_owners TO signpuddle;
GRANT INSERT, UPDATE (name, description, kind, icon, language, country, region,
  public_level, registered_level, policy_revision, archived_at) ON collections TO signpuddle;
GRANT INSERT, UPDATE, DELETE ON collection_grants TO signpuddle;
GRANT SELECT, INSERT, DELETE ON grant_reviews, collection_settings_forms TO signpuddle;
GRANT SELECT, INSERT, UPDATE (fields), DELETE ON collection_creation_forms TO signpuddle;
GRANT SELECT (collection_id, owner_id, deleted_at) ON entries TO signpuddle;
GRANT SELECT, INSERT, DELETE ON alphabet_mappings TO signpuddle;
GRANT UPDATE (content_revision) ON collections TO signpuddle;
GRANT INSERT ON audit_events TO signpuddle;
GRANT SELECT ON local_accounts, local_installation, principals TO signpuddle;
GRANT SELECT, INSERT, DELETE, UPDATE (last_activity, recent_auth_time, authorization_revision) ON local_sessions TO signpuddle;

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

For either authentication mode migrate through 036 and grant the web role
these additional permissions. Anonymous-only installations still need just
the public views listed above.

```sql
GRANT SELECT ON iswa_symbols, case_folds TO signpuddle;
GRANT SELECT, INSERT (sign, signtext, text, source, detail, attribution, topic, created_by, updated_by, collection_id, owner_id),
  UPDATE (sign, signtext, text, source, detail, attribution, topic,
  updated_by, updated_at, revision, deleted_at) ON entries TO signpuddle;
GRANT SELECT, UPDATE (owner_id) ON assignable_entries TO signpuddle;
GRANT SELECT ON unassigned_entry_references TO signpuddle;
GRANT INSERT ON entry_revisions TO signpuddle;
GRANT SELECT, INSERT, DELETE ON terms TO signpuddle;
GRANT SELECT, INSERT, UPDATE, DELETE ON drafts, draft_recoveries TO signpuddle;
```

Split preserves the first published attribution as original credit. Later
edits may change attribution and supply a separate public credit for that
revision. Leave it blank to use the localized editor fallback. Readers
with access can open **Revision history** for dates and changed fields.
Migration 028 preserves attribution as original credit only at revision one.
Earlier revisions without records stay unavailable.

Choose **New Entry** with Add. The writer becomes the initial Entry Owner.
Use **Mine** to find Entries you currently own in a Collection or search.
With View you can choose **Edit Entry** on your own work. Editing other
Entries still requires Edit. Ownership gives no extra access to private
Collections, attachments or deletion.

With Manage, open **Reassign Entry** on an Entry or **Reassign contributions**
on the Collection. Confirm recent sign-in. For a bulk transfer, choose a
current owner or historical username. Only Entries still owned by that
contributor in this Collection are eligible. Enter the recipient’s **Internal SignPuddle ID**
or **Local account ID** from **My session** using an account from the same issuer.

Review the owner, Entries and recipient, then confirm or cancel. If the set
or ownership changes, review again. All reviewed Entries move together.
Reassignment changes **Mine** and owner editing.
Credit, drafts and grants stay with their original accounts. The recipient
still needs View. The audit records the transfer separately from published
revisions.

Migration 029 sets ownership on older Entries only when the creator matches
the interactive creation audit for that Entry and Collection. An import
approver or a name in the attribution field cannot establish ownership.
Web imports leave new Entries unowned and preserve ownership on updates.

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

When another writer publishes first, choose a version for each differing
field and select **Save and review draft**. Check the revised draft before
selecting **Publish**. Migration 027 keeps the original language tags for
each spelling in new edits. Older drafts can recover only the tags still
available on the Entry.

For OIDC Collections that also require a Site Grant, the schema owner can set
`collections.require_site_grant` to true and increment `policy_revision`
in the same update. This checks fresh UserInfo for the exact add, edit or
manage role covering the stored location. Publishing an owner edit requires
the same fresh Edit Site Grant as any other edit. Leave the flag false on local
installations, which cannot supply Site Grants.

## Web import

Migrate through 030 and add these permissions to the authenticated role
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
with one apostrophe. Only CSV removes this protective prefix. Use only the
v1 fields. The worker rejects extra fields, including ownership and permission
claims. JSON `collection` is a source label or the target Collection UUID.
A different UUID fails validation. Legacy keys, dates and attachment descriptors
are informational. Attribution is display text. Entry limits
match the writer, including 100 terms of up to 256 characters each and 4,096
characters for their escaped lines. Keep CSV records and compact JSON Entries within
128 KiB of UTF-8 and JSON nesting within eight levels.

PostgreSQL stores private chunks transactionally with the receipt. The worker
renews a 30-second lease every five seconds. During application the worker
holds the job lock and renews between Entries on the same transaction.
Progress for that phase becomes visible with the committed batch. The worker
retries transient failures after five and ten seconds. After three attempts
the admin can retry from the status page. Cleanup removes inputs and staged
rows after 24 hours in a non-running, non-queued state. This expires pending
approvals and preserves the receipt for replay. Successful batches append
one `entry-import` audit event and advance the Collection content revision once.

After building, run `LONG_IMPORT=1 node --test test/web-import.test.js`
to rehearse a worker crash, validation exceeding 100 seconds, application
beyond the initial lease and session closure after renewal on synthetic data.

## Collection exports

Migrate through 038. Every authenticated writer needs the queue grants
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
export projection read-only for nginx. The standalone example uses
`/var/lib/signpuddle/exports`. On Nexus use the rendered instance alias.
Keep `export-stage/`, `export-private/` and `export-withdrawn/` outside all nginx mounts.
Entry deletion moves the committed generation into `export-withdrawn/` on the
same filesystem until commit. Reconciliation can recover it after an interrupted
rollback if PostgreSQL still selects it for a public Collection.
Include [exports.conf](deploy/nginx/exports.conf) in the server block.
Use the service account and umask 0022 for publication. Disable proxy
and edge caching, purge any previous copies, exclude download requests
from logs, apply staging access controls and run `nginx -t` before reload.

Run the supervised `npm run worker` described above. With storage configured,
each cycle also claims up to one export. Public changes coalesce by Collection.
Managers with recent sign-in and any required Manage Site Grant can choose
**Refresh downloads** in Collection settings. Use **Check build status** while
a job is queued or running. Readers keep the last successful version until
the replacement is ready. If a switch transaction fails, the worker checks
the live pointer and restores the eligible committed generation or withdraws
the failed first publication. Reconciliation covers interrupted recovery.

A build uses one repeatable-read snapshot and a 30-second renewable lease.
The worker checks SHA-256 by reading each completed file back before switching
the directory pointer. Collection settings show the target revision, the
number of files written and any build or publication failure. The worker
makes up to three attempts.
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
directly. For larger Collections choose **Prepare download**. The private
receipt shows the revision, expiry, attempts and number of Entries processed.
Use **Check download** to refresh it manually. Automatic checks leave the
session idle clock unchanged. When ready, download the file from the receipt.
If preparation fails, use **Try again**. The link expires one hour after
the request. Changes to access,
policy or content invalidate the result. Every request checks the live
session and Collection access. Prepared downloads support single HTTP byte
ranges. No private SignMaker feed is published.

## Offline legacy migration

Build the release, migrate through 030 and grant the web role SELECT on
`legacy_ui`. Provision a separate database login `signpuddle_import` with
CONNECT and apply `db/import-grants.sql` as owner. Run from the release root
on Node 22.13+ or newer LTS with FFmpeg and util-linux. Load the operator
`DATABASE_URL` and instance `MEDIA_ROOT` from protected configuration. Keep
PostgreSQL statement and parameter logging disabled for this operation.
Use invented data only in development, staging, tests and ticket evidence.

To prepare the export from a frozen, read-only `sp20/data` tree,
run the converter after `npm run build`. Use a dedicated private output
directory outside the source tree. The command replaces the SQLite file
and prints JSON counts.

```sh
npm run --silent signpuddle-snapshot -- --sp20-data "$DATA" --out "$SNAPSHOT" --sgn 4 --ui 1
```

Use comma-separated IDs for `--sgn` and optional `--ui`, or `--all` for
all numbered sign and UI files. Supported files in `sgn/<N>/<sid>.<ext>`
go into the adjacent `media/` tree. `--attachments-dir DIR` also copies
that layout under DIR. Use a fresh directory per export to avoid stale media.
Embedded renderings are ignored. The importer verifies the media bytes.

Review metadata before use. Collections default to private dictionaries,
with country from the country attribute or ISO name suffix (fallback US)
and language from the file (fallback ASL for 4, und otherwise). The first
single FSW term supplies sign, passages supply signtext, and video text
goes in detail. Missing dates use the other date or the Unix epoch.
By default the converter skips invalid Entries and their attachments.
The JSON summary includes `skippedEntries` and `skippedByReason`.
Use `--report <path>` to save a JSON list of skipped Entries with each
puddle number, original Entry ID, reason and message. The summary then
includes `reportPath`. Use `--strict` to stop at the first invalid Entry
and leave the previous snapshot intact.

UI files need a supported locale (UI 1 defaults to en), a v1 key in
`key` or the first term, and a message in text or the next term. Only
reviewed messages (`reviewed="1"`) or exact approved translations are
included. Check stderr for skipped messages.

By default `puddleuser` is empty. Only for authorized migrations,
`--include-users` reads selected username grants from `$DATA/security.db`
without copying email or password columns. Entry attribution retains `usr`.

Only add `--trust-usr` when the operator has verified that the original
Entry `usr` attributes in the selected frozen SPML identify historical
owners. This option writes a separate private `entry_owners` table from
those attributes. A verified name longer than the 200-unit attribution
limit stays intact in private evidence with public credit unset.
The option does not require `--include-users`. Omit it for
unverified or mixed sources. Public attribution and original credit alone
never establish ownership. Keep the export and its directory private.

Use an approved, frozen UTF-8 SQLite export in its own read-only directory
outside the checkout and separate from the media store. Finish and close the
export with no pending journal or WAL. Keep temporary space private. Never
point the importer at a live database, credential store or backup tree.
Supply six ordinary SQLite tables, including empty ones, and optionally
`entry_owners` for reviewed historical ownership.
It opens the snapshot immutable and read-only. It has no PHP or XML parser.

| Table | Columns in the approved export |
| --- | --- |
| collections | sgn, name, description, kind, icon, language, country, region, public_level, registered_level |
| entries | sgn, sid, sign, signtext, text, source, detail, attribution, created_at, updated_at |
| terms | sgn, sid, ordinal, term, language |
| attachments | sgn, sid, attachment, filename, mime |
| puddleuser | puddle, user, security |
| messages | ui, locale, key, message, reviewed |
| entry_owners (optional) | source, sgn, sid, username, provenance, checkpoint |

- Use positive 32-bit integers for sgn, sid, ordinal and ui. Scope sid to
  sgn and ordinal to the Entry. Supply UTC timestamps ending in Z with
  seconds and up to six fractional digits. Use NULL for absent region,
  optional Entry fields and term language. Supply canonical FSW in at
  least one of sign and signtext. Use the Collection form's approved kinds,
  icons and geography. Uncertain integer access defaults become 0/0 and
  set `collections.policy_review`.
- Each owner reference requires source `sp20`, the exact numeric pair,
  and an exact nonblank username of at most 256 UTF-16 code units.
  Use `spml-usr` for the one verified original and `reviewed` for separately
  verified references to the same owner. For each reference, `checkpoint`
  is the lowercase hex SHA-256 of UTF-8
  `JSON.stringify(["sp20", sgn, sid, provenance, username])`. This detects
  inconsistent records. Trust comes from approval of the offline snapshot.
  Identical names count once. Conflicting originals or any invalid reference
  leave the entire Entry without new evidence. Review the protected source
  and prepare a corrected export. Never reconstruct names from attribution.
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
The `owners` totals count Entries by new evidence (`accepted`), matching
evidence (`skipped`), existing ownership (`transferred`) and missing,
ambiguous or inconsistent references (`review`, including orphan groups).
Review alone does not prevent content import. Migration 030 keeps the
references in `legacy_entry_owners` and pins the set to the Entry checkpoint
in `migration_items.owner_digest`. Reapply a reviewed snapshot to supply
evidence for an unchanged older import. Conflicting evidence on replay
requires investigation. The importer never assigns a principal or grants
access from an owner reference.
Keep the original snapshot immutable and correct a separate export.
Before cutover run full reconciliation and check missing, conflicts,
rejections, pending totals, verified checksums and policy reviews.

## Account Claim receiver

Login owns proof, recovery, and dispute handling. Only a signed delivery
can establish a Legacy Identity. A browser session, UserInfo, Site Grant or
public credit cannot establish one. Keep delivery disabled until the paired
receiver, ingress and reconciliation have been rehearsed together.

- Provision a separate login role named after the database with suffix
  `_claims`, following the [runtime role restrictions](deploy/runtime.sql).
  Run the migration step again to apply [receiver grants](db/claim-grants.sql).
  Keep the web, import and local roles separate. Disable logging of bind
  parameters, including on error, at PostgreSQL. Exclude bodies, usernames,
  tokens, receipts and secrets from proxy, application and diagnostic logs.
- For the optional `signpuddle-claims@staging.service` or
  `signpuddle-claims@production.service`, create the separate system user
  `svc-signpuddle-test-claims` or `svc-signpuddle-claims` with no home or
  login shell. The unit uses the instance group for read-only release
  access. Keep its database password in a root-owned 0600 `claims.env` with the instance prefix described below. Supply that role's
  `PGPASSWORD`, the registered `OIDC_CLIENT_SECRET` and the paired
  `SIGNPUDDLE_ORIGIN`. Include staging Login Access settings when required.
  The unit runs `deploy/start <instance> claims` on loopback port 3211
  for staging or 3210 for www. Set `SIGNPUDDLE_CLAIMS_PORT` consistently
  for the unit and nginx if overriding it. Apex and local mode are ineligible.
- Render with `--claims` only when ready. By default nginx closes this
  path. Admit only HTTPS `POST /account-claims` at the paired host through
  the outer staging gate. Preserve the browser gate, block plaintext and
  redirects, and disable caching. The generated include strips browser
  credentials, limits the body to 16 KiB and respects `--freeze`.
- Login sends a raw `application/jwt` body. The receiver checks the paired
  issuer's discovered RS256 key, the `account-claim+jwt` type, exact endpoint
  audience, client and 60-second lifetime on every request. The UUID
  `claim_id` is the binding's evidence reference. The exact historical name
  and issuer identify one owner. A conflict returns 409 and records a digest
  for review. Invalid proofs never enter the database.
- Binding, historical grant restoration, transfers of still-owned Entries and
  audits commit together. Only then does HTTP 204 carry the token-specific
  `SignPuddle-Claim-Receipt`. Matching retries acknowledge without restoring
  revoked rights or moving reassigned work. A new qualifying name may restore
  the highest verified historical level for its Collections. Preserve
  stronger access and review mismatched import checkpoints separately.
  A binding persists even if no eligible data has arrived.

### Recover local claim effects

The claims service runs a restricted worker on startup, after successful
Collection import or resume (including publication), after a new binding
commits and once a minute. Either transaction can commit last. Database
notifications carry no payload. A missed notification needs no replay.
The worker checks committed bindings for its issuer against pending grants
and still-owned Entries in active Collections. It checks the import evidence
under lock and commits effects with their audit and revision.

For an immediate pass after an interrupted or offline import, run this from
the built SignPuddle release as the instance's claims service user with its
protected claims environment. Keep ingress closed during offline work.

```sh
deploy/start "$instance" reconcile-claims
```

This command uses only the paired SignPuddle database. It cannot recover
a missing Login delivery. Repeat as needed. Compare aggregate counts only.

- `grants` counts newly consumed historical grants, even when stronger access
  was already present. `entries` counts new transfers. Both should settle at
  zero without new evidence.
- `review` counts newly quarantined grants and untrusted Entry matches seen
  in this pass. Entry mismatches can recur. Check the protected import
  checkpoints and quarantine before proceeding. Never clear effect records
  to force a retry.
- A nonzero exit or rising service failure counts call for checking the
  pairing, restricted role, database health and migrations before rerunning.
  Earlier transactions may already have committed. Keep diagnostics free of
  identifiers, proof material, database errors and request headers.

### Recover missing Login deliveries

Keep delivery disabled during preflight. Verify the [registration](#coordinating-the-www-registration),
client secret, same-origin callback and signed-out destinations, isolated
database and keys, receiver and local catch-up. Rehearse staging first.
Production requires separate approval and the coordinated www switch.

| Instance | Exact Login issuer | Client | Receiver |
| --- | --- | --- | --- |
| Staging | `https://login-test.signwriting.org` | `signpuddle-test` | `https://test.signpuddle.org/account-claims` |
| Production | `https://login.signwriting.org` | `signpuddle-www` | `https://www.signpuddle.org/account-claims` |

1. Verify SignPuddle web health and dedicated receiver readiness. Check
   gated ingress with the exact service exception above, retaining browser
   protection. Require rejection of invalid requests without a receipt.
   If disabled or mismatched, leave `receiveClaims` unset, render without
   `--claims`, stop the claims unit and resolve the pairing before continuing.
2. Only after readiness, the Login operator sets `"receiveClaims": true`
   on exactly one paired confidential client in `LOGIN_OIDC_FILE`, restarts
   Login and checks that its `/healthz` returns HTTP 200.
3. In the Login release with the Login operator environment, confirm
   `LOGIN_ORIGIN` equals the exact active issuer above. Run
   `npm run operator -- reconcile-claims "$LOGIN_ORIGIN"`. A disabled or
   mismatched active pairing must refuse the command. Record only
   `queued=N`. Repeating it queues missing deliveries for existing Legacy
   Identities and preserves references, leases and acknowledgements.
   Never pull claims, query the other service's database or mint a token
   to bypass delivery.
4. Login follows no redirects and times out after five seconds. A lost or
   substituted receipt leaves delivery pending. After its one-minute lease
   expires, Login retries with a fresh assertion and the same `claim_id`,
   including after restart. Leave leases and receipts to Login. Login's
   Linked identities shows pending until it records the matching receipt.
   Acknowledgement confirms acceptance and can precede import. It does
   not guarantee continuing access after revocation.

Rehearse with `npm run build` and
`node --test --test-concurrency=1 test/account-claims.test.js test/legacy-claims.test.js test/nexus*.test.js`.
Keep Login's `receiveClaims` unset during pre-activation verification.

## Legacy bookmarks on signbank.org

Migrate through 030, rerun `db/import-grants.sql` and grant the web role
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
upstream signpuddle_bookmarks { server 127.0.0.1:3200; }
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

On Nexus, use the [instance configuration](#nexus-deployment) and enable
the persistent `signpuddle-activity@staging.timer` after registration. It runs
every 15 minutes UTC, including midnight. For a manual run start the matching
service. Outside systemd run `node dist/report-activity.js` with `DATABASE_URL`,
`SIGNPUDDLE_ORIGIN`, `ACTIVITY_TOKEN_FILE` and both Access variables for gated
Login staging. Local mode (`AUTH_MODE=local`) skips recording and delivery.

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

## Nexus deployment

Use the staging column first. Production activation, signbank.org routing and
legacy jobs are separate cutover work. All examples below use Bash.

| Binding | staging | production |
| --- | --- | --- |
| Public host | test.signpuddle.org | signpuddle.org by default, www.signpuddle.org after coordination |
| Login issuer host | login-test.signwriting.org | login.signwriting.org |
| Unix account and group | svc-signpuddle-test | svc-signpuddle |
| PostgreSQL database and role prefix | signpuddle_test | signpuddle |
| Shared PostgreSQL 17 cluster | main, 5432 | main, 5432 |
| nginx → Node / backchannel on 127.0.0.1 | 3281 → 3201 | 3280 → 3200 |
| Active release | /srv/signpuddle-test/current | /srv/signpuddle/current |
| StateDirectory and MEDIA_ROOT | /var/lib/svc-signpuddle-test | /var/lib/svc-signpuddle |
| Environment file prefix | /etc/nexus-apps/signpuddle-test- | /etc/nexus-apps/signpuddle- |

Login uses 3100 in production and 3101 in staging. Leave those ports to Login.
[deploy/instance](deploy/instance) accepts `SIGNPUDDLE_PORT` for Node and
backchannel logout, `SIGNPUDDLE_ORIGIN_PORT` for nginx, and `PGPORT` for
PostgreSQL (default 5432, including migration and restore). Supply matching
overrides to the operator shell, renderer and affected services. Update the
outer proxy and Login registration when changing ports. The browser smoke
uses the public HTTPS hosts regardless of loopback port.

### Provision each instance once

Use separate databases on the shared PostgreSQL 17 cluster with loopback
listeners, SCRAM authentication and database-specific `pg_hba.conf` rules.
Disable statement, parameter and error detail logging for these
connections. Create four LOGIN roles per column with independent passwords
and no memberships, role administration, superuser, replication, database
creation or RLS bypass. Append `_owner`, `_web`, `_worker` and `_activity` to
the database name. Create the database with the first role as owner. It
installs pg_trgm. Keep the owner's connection in an operator-only 0600
PGPASSFILE outside the checkout. [runtime.sql](deploy/runtime.sql) grants
the three non-owner roles and checks effective privileges after migration.
These grants replace the incremental local-development examples above.

Install Node LTS on the system PATH, FFmpeg, util-linux, PostgreSQL client
tools and nginx with realip. Use `useradd --system --user-group
--no-create-home --shell /usr/sbin/nologin "$account"` for the matching
account. Exclude SFTP accounts from all groups and directories below.

```sh
instance=staging
account=svc-signpuddle-test
base=/srv/signpuddle-test
data=/var/lib/$account
sudo install -d -m 0750 -o root -g "$account" "$base" "$base/releases"
sudo install -d -m 0711 -o "$account" -g "$account" "$data"
sudo install -d -m 0755 -o "$account" -g "$account" "$data"/{public,media/public,exports}
```

The service writes public media to `$data/public`. Expose it read-only at
`$data/media/public` in nginx's mount namespace. Keep the whole exports
tree together so the relative pointers in `exports/live` resolve. For
example, add the following to an nginx.service drop-in for staging and
restart nginx after a daemon reload in the agreed maintenance window.

```ini
[Service]
BindReadOnlyPaths=/var/lib/svc-signpuddle-test/public:/var/lib/svc-signpuddle-test/media/public
BindReadOnlyPaths=/var/lib/svc-signpuddle-test/exports
```

Repeat with the production paths when provisioning production. Keep state
on one filesystem. Only the service writes there. Keep originals, private
downloads and staging directories private. If overriding `MEDIA_ROOT`, update
the nginx mounts and render with that value. Allow the new path for writes
in the relevant systemd units. For a custom `SIGNPUDDLE_RELEASE_ROOT`, change
`WorkingDirectory` to its `current` symlink and pass the root to `deploy/switch`.

Install root-owned 0600 systemd environment files under `/etc/nexus-apps/`.
Append each filename below to the instance prefix in the table above,
for example `/etc/nexus-apps/signpuddle-test-web.env`.
Use independent values in each instance.
[deploy/start](deploy/start) binds the Unix identity, database role,
port, origin, OIDC mode and storage to the selected instance and command.

| File | Settings |
| --- | --- |
| web.env | PGPASSWORD for the web role, also used by reconciliation |
| worker.env | PGPASSWORD for the worker role |
| login.env | OIDC_CLIENT_SECRET, OIDC_ALLOW_RENEWAL=true after registration, PARTNER_TOKEN_KEY_FILE |
| activity.env | PGPASSWORD for the activity role and ACTIVITY_TOKEN_FILE |

Use absolute paths to separate service-owned 0600 [renewal](#optional-renewal)
and [activity](#daily-activity-telemetry) files. The service account needs
traversal access to their parent directory.
By default omit both Access credentials. If Login staging requires a
service token, put both `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`
in the staging login.env and activity.env files. A partial pair fails startup.
With `CF_ACCESS_REQUIRED=1` both are mandatory for web, worker and activity.
Use [Service Auth tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)
scoped only to Login staging. Keep Basic and Bearer authorization intact
on Login's proxy and remove Access headers there. The partner uses the
Access header pair only for the pinned staging issuer and follows no redirects.
Confirm the [registration](#sign-in-with-login), callback, signed-out URI,
renewal consent, [loopback logout URI](#back-channel-logout) and site-bound
new_signs token with the matching Login operator. Verify distinct issuer
keys, client secrets, renewal keys and tokens privately. Record pass/fail only.

### Coordinating the www registration

Production defaults to `https://signpuddle.org`. Keep that configuration
until the SignPuddle, Login and ingress operators schedule the switch
together. Both production choices use the same production instance, one
at a time. Staging stays on `https://test.signpuddle.org` with its own
database, storage, roles, keys and synthetic accounts. Local authentication
is unavailable on all three hosts.

1. Rehearse staging first. Agree on the exact [Login registration](#sign-in-with-login)
   and [private listener](#back-channel-logout). For www provision the distinct
   `signpuddle-www` client, `https://www.signpuddle.org/auth/callback` and
   `https://www.signpuddle.org/signed-out`. Generate each client secret from
   at least 32 random bytes and use fresh renewal
   secrets. Review and appoint Site Grants explicitly for `www.signpuddle.org`.
   Preserve the apex registration for rollback. Keep `receiveClaims` unset.
   Apex is never eligible. Only after separate
   receiver verification may Login enable delivery on one paired registration
   per issuer, with the staging service path admitted separately from browsers.
2. Register a fresh site-bound `new_signs` token. Drain the old reporting
   queue and agree with Login how to retire apex totals before resuming
   the timer. Rebuilding reports under www includes historical days, so
   summing both sites would double-count activity.
3. Prepare TLS, DNS and the outer proxy for both production names. Preserve
   the exact Host without a port on the shared production listener. Disable
   generic redirects, caching and sensitive logs. Export
   `SIGNPUDDLE_ORIGIN=https://www.signpuddle.org` when rendering production
   and set it in **both** production login.env and activity.env. Keep any
   explicit OIDC settings consistent. Do not load Login secrets into the
   reporting service.
4. From the built release with the matching protected Login environment
   loaded, check the proposed registration offline before switching.

   ```sh
   deploy/start "$instance" verify-registration < "$private_registration"
   deploy/nginx/render "$instance" > "$candidate"
   ```

   Use a protected 0600 JSON file outside the checkout with `issuer` and
   one `client` object containing Login's `id`, `secret`, `site`, `redirectUri`,
   `postLogoutUri`, `backchannelLogoutUri` and any `receiveClaims` setting.
   Never copy Login's issuer keys or other clients. The check compares
   local settings only. Confirm separate secrets across environments
   privately. Record pass or fail and remove the temporary input.
5. Follow [release and rollback](#release-and-rollback) with ingress closed.
   Drain pending sign-ins, revoke old sessions and require fresh sign-in.
   Validate the generated include with `nginx -t`. Check www health, sign-in,
   sign-out, private logout, literal grant scope and SignBank destinations.
   The apex server strips credentials and temporarily redirects only GET
   and HEAD reading links for the directory, Collections, searches and
   Entries. Verify callbacks, logout, service requests and writes never
   redirect. Do not migrate cookies or visit state.

For rollback close both hosts, stop services and timers, retire www sessions
and restore the previous apex client, grants, secrets, telemetry registration,
units and ingress together. Remove the www selection from the operator shell
and both environment files. Restore the matching include and release, check
nginx and repeat the apex checks before reopening. Keep claim delivery off
and confirm which site owns historical reports before resuming delivery.

### Ingress

Nexus uses the standard Cloudflare proxy with Full (strict) TLS and
Authenticated Origin Pulls. The host's TLS virtual host verifies the client
certificate and proxies to the rendered HTTP listener on 127.0.0.1:3281
for staging or 127.0.0.1:3280 for production. Preserve the instance Host and
trusted CF-Connecting-IP. Staging is publicly reachable by default. It needs
neither cloudflared nor Cloudflare Access. The staging include always sends
`X-Robots-Tag: noindex, nofollow`, including static files and errors.

For optional Access protection, configure whole-host policies for both
staging hosts, validate the JWT signature and audience upstream and enable
Service Auth on Login staging. Set `CF_ACCESS_REQUIRED=1` in the staging
login and activity files and export it when rendering and running the smoke.
`deploy/nginx/render staging --cf-access` enables the same header check for
nginx alone and works with `--freeze`. The check rejects a missing assertion
with 403. It cannot validate a JWT.

Never expose the loopback ports directly. Purge stale objects and bypass
edge caching across both staging hosts and all dynamic, media and export
routes in production. Apply noindex, nofollow to staging edge responses
as well. nginx trusts CF-Connecting-IP from loopback, replaces Host and
forwarding headers,
forwards only application cookies and selected browser headers, and denies
public back-channel delivery. Express trusts only 127.0.0.1.

### Release and rollback

From a clean committed checkout on a Debian builder matching the host,
install the test prerequisites below and run `deploy/package`. It builds
HEAD from the lockfile, verifies units, typechecks, runs the serial suite
and produces a runtime archive and SHA-256 under work/. Transfer securely.
Verify the digest against the independent build record. Use the full
commit ID for `revision`. Keep prior artifacts, nginx includes, unit files
and protected configuration available for rollback.

Before switching, close ingress, drain writes, stop this instance's timers
then its services, and take a matching backup. On first installation skip
the stop. Run the following from the same operator shell as provisioning,
with the verified absolute archive path and PGPASSFILE set. Use an operator
with read and traversal access to the root-owned 0750 releases. The service
can read the active release through `current` and cannot modify it. Stop on any error.

```sh
set -eu
release="$base/releases/$revision"
sudo mkdir -m 0750 "$release"
sudo tar --no-same-owner -xzf "$archive" -C "$release"
sudo chown -R root:"$account" "$release"
sudo chmod -R u=rwX,g=rX,o= "$release"
cd "$release"
test "$(cat REVISION)" = "$revision"
deploy/start "$instance" migrate
deploy/verify-units
sudo cp -R deploy/systemd/. /etc/systemd/system/
sudo systemctl daemon-reload
sudo SIGNPUDDLE_RELEASE_ROOT="$base" deploy/switch "$instance" "$revision"
conf=$(mktemp)
deploy/nginx/render "$instance" > "$conf"
sudo install -m 0644 "$conf" "/etc/nginx/conf.d/signpuddle-$instance.conf"
rm "$conf"
sudo nginx -t
sudo systemctl start "signpuddle-reconcile@$instance.service"
sudo systemctl enable --now signpuddle-{web,worker}@"$instance".service
sudo systemctl enable --now signpuddle-{reconcile,activity}@"$instance".timer
sudo systemctl reload nginx
```

Retain the shared signpuddle-.service.d hardening and all staging user
drop-ins. Template changes affect both instances
on next start. Coordinate shared unit changes before installing them.
For staging, open only test.signpuddle.org after host checks. For rollback, close
ingress again and run the following with the previous compatible revision.

```sh
sudo systemctl stop signpuddle-{activity,reconcile}@"$instance".timer
sudo systemctl stop signpuddle-{activity,reconcile,web,worker}@"$instance".service
sudo SIGNPUDDLE_RELEASE_ROOT="$base" deploy/switch "$instance" "$previous"
```

Restore the matching configuration and units, reload systemd, validate nginx,
reconcile and restart as above. Repeat health, login, media and queue checks
before reopening. Never run a down migration over accepted writes. If schema
or files are incompatible, keep writes closed, restore in isolation and
reconcile the delta before switching. Record both revision IDs, checksums,
health and any recovered writes. Rehearse switching back on staging only.

### Host checks and monitoring

```sh
getent passwd svc-signpuddle-test svc-signpuddle
pg_lsclusters
sudo ss -ltnp '( sport = :3200 or sport = :3201 or sport = :3280 or sport = :3281 or sport = :5432 )'
systemctl show signpuddle-{web,worker,activity,reconcile}@staging.service \
  -p Id -p User -p MainPID -p WorkingDirectory -p EnvironmentFiles -p StateDirectory \
  -p ProtectSystem -p PrivateTmp -p NoNewPrivileges -p MemoryMax -p Result -p NRestarts
sudo find /etc/nexus-apps -name 'signpuddle-*.env' -type f -printf '%m %u:%g %p\n'
systemctl list-timers 'signpuddle-*'
curl -fsS http://127.0.0.1:3201/healthz
df -h /var/lib/svc-signpuddle-test
```

Match PIDs, accounts, paths, loopback ports and limits to the units.
Check mode 600, non-login shells, read-only mounts, private originals and
`nginx -t`. Run the following through psql on the intended cluster as the
owner. Confirm the expected runtime roles, no schema creation, no migration
writes and no cross-role reporting access. Review table and column grants
with `\dp public.*` against runtime.sql.

```sql
SELECT current_database(), current_user, inet_server_port(), max(version) FROM schema_migrations;
SELECT rolname, has_schema_privilege(rolname,'public','CREATE') AS ddl,
  has_table_privilege(rolname,'schema_migrations','UPDATE') AS migrate,
  has_table_privilege(rolname,'activity_reports','UPDATE') AS report
FROM pg_roles WHERE rolname IN (current_database() || '_web',
  current_database() || '_worker', current_database() || '_activity');
SELECT status, count(*), min(created_at) FROM jobs GROUP BY status;
SELECT status, count(*), min(available_at) FROM exports GROUP BY status;
SELECT count(*) FROM exports WHERE actor_id IS NULL AND (manifest->>'revision')::int IS DISTINCT FROM revision;
SELECT status, count(*), min(next_attempt) FROM activity_reports GROUP BY status;
SELECT count(*) FROM partner_session_status WHERE closing_at IS NOT NULL;
```

Alert on health failure, service exits or restarts, missed timers, stuck
leases, overdue queues, stale manifests, growing revocation backlog, checksum
failures and low disk space. Separately probe issuer discovery and a synthetic
privileged request. In the web and worker journals, each nonempty one-minute
window emits a failures object with grantChecks (failed Site Grant fetches),
redirectMisses (unresolved Legacy Redirects), forbidden (403) and unavailable
(503). These process-local counts reset on restart. Alert on increases and
check the activity service journal for separate delivery failures. For example
run `journalctl -u signpuddle-web@staging -u signpuddle-worker@staging --since
'-15 min' -o cat -g '"failures"'`. Keep URLs, queries, request bodies, authorization,
cookies, SQL parameters and identifiers out of logs, screenshots and evidence.

### Synthetic staging smoke

On the operator workstation use the same revision with Node LTS, Docker,
FFmpeg, OpenSSL, util-linux, `npm ci` and `npx playwright install chromium`.
Keep an SSH session on Nexus. Verify Authenticated Origin Pulls at the TLS
virtual host and check staging health and indexing headers through Cloudflare.
Only for Access-enabled staging, export `CF_ACCESS_REQUIRED=1` and first run
`npm run smoke:staging -- --check-gate`. Each path must redirect to an Access
challenge. Confirm Access decisions and upstream JWT validation for both
hosts. A 403 alone cannot prove that the intended policy produced it.

Use a verified synthetic @example.test account with English locale, consent
to renewal and a disposable public Collection with country and subdivision.
Give this account an explicit admin Collection Grant, with no existing new
Entry draft. Confirm the staging site and new_signs metric with Login.
Run `npm run smoke:staging -- "$collection_uuid"` in a graphical terminal.
Use the temporary Chromium window for any enabled Access challenges, Login, step-up
and logout. After renewal, the smoke signs out in another tab and submits
the open editor. Sign back in as the same writer to recover that version.
Never paste credentials into the terminal. The smoke writes one
interactive Entry, a PNG and one imported Entry per run. It checks the
manifest digest, download contents and staging robots headers. With Access
enabled, it also checks anonymous challenges on the resulting URLs.

1. At restart, run `sudo systemctl restart signpuddle-{web,worker}@staging`.
   Check 200 on port 3201. With the Login operator, follow Login's staging
   key rehearsal. Append one fresh RS256 JWK with a new kid, atomically
   replace its protected configuration and restart svc-login-test. Leave the
   old signer first through prepublication. Allow partner caches to refresh.
2. At promotion move the new signer first, keep the outgoing key published,
   and restart svc-login-test again. The smoke checks both public keys and
   waits past token expiry before requesting the same session. Use Login's
   partner smoke to verify actual old and new ID token signatures and signer
   selection. Keep both public keys until all old tokens expire plus tolerance.
   Verify back-channel delivery on loopback and 404 through the public proxy.
3. Never stop the shared PostgreSQL cluster. Rehearse database outage and
   recovery with `node --test test/health.test.js` on the workstation against
   disposable PostgreSQL. Confirm 503 during the outage and 200 after recovery.
4. After UTC rollover start `signpuddle-activity@staging.service` and inspect
   the aggregate counts and delivery states in both staging systems. Expect
   one additional contribution to each geographic total. Correct the synthetic
   event as owner, rerun and confirm replacement, including zero for the
   last event. Rehearse rollback. Record results and UTC times in issue 23.

For local rehearsal run `npm run build` and
`node --test --test-concurrency=1 test/nexus*.test.js test/health.test.js test/login.test.js`.
These use synthetic HTTPS issuers, Chromium, disposable PostgreSQL and nginx.
They exercise wrong-issuer denial and overlapping keys without changing live
configuration. They cannot certify Nexus, Access or actual Login registration.

### Backup and isolated restore

Every night quiesce writers and timers, record the revision and UTC time,
run `pg_dump -Fc --exclude-table-data=visit_bookmarks` as owner and snapshot the matching entire data tree,
including .installation, objects, hard links, permissions and export
generations. Verify checksums on encrypted protected storage on imac-linux
outside the legacy trees. Resume writers after the consistent snapshot.
Keep database, OAuth, Access, activity and renewal secrets in separate
restricted custody. Login retains issuer private keys. Never put credentials
or backup contents in a ticket.

Rehearse on an isolated, network-restricted PostgreSQL 17 cluster with no
outbound Login, telemetry, timers or public ingress. Use a backup taken after
migration 019. Recreate the four role names with fresh credentials and any additional grant
recipients such as `signpuddle_import` (NOLOGIN for restore). Create
an empty `signpuddle_test_restore` owned by `signpuddle_test_owner`. Verify
the archive and media checksums before extraction. Set PGHOST, PGPORT and
PGPASSFILE for this isolated cluster only. Run from the matching release.

```sh
deploy/restore staging "$dump"
psql -X -w -U signpuddle_test_owner -d signpuddle_test_restore -v ON_ERROR_STOP=1 \
  -c 'SELECT count(*) FROM partner_sessions' \
  -c 'GRANT CONNECT ON DATABASE signpuddle_test_restore TO signpuddle_test_web'
DATABASE_URL="postgres://signpuddle_test_web@127.0.0.1:$PGPORT/signpuddle_test_restore" \
  MEDIA_ROOT="$isolated_copy" node dist/reconcile-media.js
```

[restore](deploy/restore) loads the ISWA inventory before validating Entries,
invalidates sessions, visit bookmarks, callbacks and unused draft bindings, pauses imports for
fresh approval, discards private download receipts and releases interrupted
public builds. Require zero sessions, preserved drafts, verified original
bytes and matching public manifest digests. Inspect queued and failed builds,
retry eligible work in isolation and check withdrawn files stay inaccessible.
Keep the copy offline on any failure. For actual recovery retire old credentials
with Login, replace the renewal key, reconcile accepted writes and outstanding
reports, reapply runtime grants on the matched database and require fresh
sign-in before allowing writes. Never point a live service at the rehearsal.

## Production cutover

**Hold production until [ticket 24](.scratch/signpuddle/issues/24-rehearse-and-cut-over-production.md)
has live evidence and a recorded 302 decision.** Keep separate decisions for
the freeze window, opening writes, 301 and retiring jobs. Record UTC times,
release and configuration revisions, aggregate totals, synthetic route samples
and operator approval references. Keep snapshots, identities, credentials,
raw logs and detailed reconciliation outside the tracker and checkout.

Rehearse locally with the [test prerequisites](#local-development).

```sh
npm run build
node --test --test-concurrency=1 test/cutover.test.js test/bookmarks.test.js \
  test/exports.test.js test/legacy-claims.test.js test/nexus*.test.js
```

### Evidence required before scheduling

1. Complete [Nexus staging](#synthetic-staging-smoke), including ingress checks,
   restart, signer overlap, logout, telemetry correction, isolated outage
   recovery and restore. With Login, close [the claim handoff](#account-claim-receiver).
   Use different synthetic pending grants for password, email and reviewed
   conflict. Observe denial before proof, the intended Collection and level
   after delivery, the audit, denial to the other account and safe backfill
   after revocation. Stop if any link is inferred or delivery is unavailable.
2. Rehearse the signbank.org include on an isolated staging virtual host
   with restricted operator access, pointing only to the staging resolver. Verify old PHP
   search parameter names with the legacy operator. Repeat the GET and HEAD
   matrix in test/bookmarks.test.js for **each** prefix. Check one hop,
   exact origin, locale, Collection, Entry, search and tools, plus 404 for
   missing, duplicate, ambiguous and private targets. Fetch the destinations.
3. Round-trip synthetic public and private CSV and JSON through export,
   import preview, approval and download. Compare counts, ordered terms,
   FSW and media references. Check manifest sizes and SHA-256, private
   no-store, anonymous and revoked denial, and withdrawal of stale public
   files. Load dictionary and alphabet in SignMaker and select an alternate.
   Record the source of each alphabet mapping. The SQLite snapshot has no
   alphabet table. Use the offline step below for the initial mappings.
4. Repeat [host checks](#host-checks-and-monitoring) using the production
   column, including ports 3280, 3200 and 5432, `@production` units, the
   `signpuddle` database, `svc-signpuddle` and both read-only projections.
   Verify distinct credentials and key custody, Login issuer, client, site,
   callback, logout, renewal, claim and activity registrations with Login.
   Verify a production backup restored in isolation using the production
   role names and `deploy/restore production`. Check capacity for both
   snapshots, builds and rollback. Keep production ingress closed.

### Consumer inventory and rollback path

Confirm each producer, mirror and reader with its owner. Record the last
successful run, replacement URL or disposition, freshness target, comparison
result, rollback command reference and acceptance. Unidentified readers or
missing replacements block the switch.

| Legacy workflow | Evidence to obtain |
| --- | --- |
| `daily-swserver.sh` public fetch, `swserver_data/swserver.db`, per-Puddle `sgn<N>.db` and `ui<N>.db`, `signpuddle.net/data/` mirror | Verify index, reference data and UI Catalog consumers individually. Move Entry readers to versioned CSV/JSON. Keep independent reference data such as `iswa.sql3` available. |
| Packed `data/spml/{sgn,ui}<N>.spml` | Verify archive and downstream readers, conversion of terms and signs, and UI locale mapping. No SPML writer ships here. |
| `daily-dict.sh` and `daily-alpha.sh` producing `dictionary-<code>.js` and `alphabet-<code>.js` | Map each code to a Collection, verify the corresponding public JSON feed and ordered alternatives in the actual client. |

Even 302 can break the nightly fetch. Preserve the old vhost, scripts,
scheduler settings, input tree and last good outputs separately. Point a
copy of the job at a private read-only legacy origin outside the redirect
include with redirects disabled. Require the expected bytes and parseable
records before replacing any output. Write to isolated temporary storage,
compare counts and checksums and verify the mirror. On staging interrupt
the public fetch, confirm no partial overwrite and repeat through the
independent origin. Move any required jobs to the verified private path
before activating redirects. Keep it usable throughout rollback.
Never test an outage
against production or modify legacy backups.

### Freeze and final import

1. Name the responsible operators, window, stop thresholds, observation
   interval and rollback owner. Obtain permission for the freeze. Put legacy
   PHP and every alias into maintenance, including GET-based writes. Stop
   legacy writers and scheduled mutations, drain requests, confirm no new
   changes and take a consistent final snapshot with an independent source
   inventory. Keep the original immutable.
2. In the [release procedure](#release-and-rollback), render the canonical
   origin with `deploy/nginx/render "$instance" --freeze`. Check the command
   succeeded before installation. Run `nginx -t`, reload and drain old workers.
   Verify a content POST returns 503 with no-store and GET health returns 200.
   The app still receives reads and POST to the exact browser sign-out path.
   Loopback, session activity, workers and timers remain independent.
   Keep ingress restricted, stop timers, web, worker, the optional claims unit and other writers,
   check for active transactions and take a matched database and storage
   backup. Never run an import against a publicly serving instance.
3. Use [offline migration](#offline-legacy-migration) with the current
   `db/import-grants.sql`, the instance service account for file ownership,
   and a dedicated import login in protected configuration. Confirm the
   database, storage and final snapshot before applying. Stop at
   every error or unexpected count. Compare the plan to the source inventory.

```sh
set -eu
npm run --silent signpuddle-import -- --dry-run --snapshot "$SNAPSHOT"
# After reviewing the plan, apply the full snapshot. Checkpoints select the delta.
npm run --silent signpuddle-import -- --apply --snapshot "$SNAPSHOT"
npm run --silent signpuddle-import -- --reconcile --snapshot "$SNAPSHOT"
```

4. Resolve omissions, policy review and conflicts before proceeding.
   After interruption use `--resume` on the same snapshot and reconcile again.
   With the worker still stopped, seed each approved public alphabet once
   as `signpuddle_import`. Supply one protected UTF-8 JSON file per Collection.
   Each pair gives a character and up to 64 ordered legacy Entry numbers in
   that Collection. For example, the invented input
   `{"sgn":91,"mappings":[["D",[9]],["a",[10,11]]}` supplies two keys.

```sh
node deploy/seed-alphabet.mjs < "$APPROVED_ALPHABET"
```

   [The seed command](deploy/seed-alphabet.mjs) requires a current import
   checkpoint and an empty alphabet. It rejects duplicate normalized keys,
   missing signs and private targets. It commits the mappings, audit and
   export request together. After interruption inspect the audit and
   stored mappings before retrying. After publication compare every key
   and ordered alternative with the approved list. Keep the source and
   approval with the protected inventory. Use Collection settings only
   after migration, since interactive edits advance the policy revision
   and correctly block replay.

5. Check no queued or running imports can apply. Start the instance's
   reconciliation service and then its worker to publish. Drain exports,
   stop the worker, rerun reconciliation and inspect queues again. A repair
   can requeue a build. Repeat until current. With writers still stopped run

```sh
npm run --silent signpuddle-import -- --cutover --snapshot "$SNAPSHOT"
```

This read-only **initial migration** check requires the full snapshot and
initialized MEDIA_ROOT. It repeats reconciliation, checks the installation,
requires nonempty Collections, Entries and public exports, and rejects
unreviewed policy, missing or changed data, unverified originals, Collections
without import checkpoints and Entries without legacy numbers (including
tombstones). It verifies live pointers, successful current revisions,
manifests, expected formats and file
digests for every public Collection. Unexpected live exports also block.
Exit 1 indicates an operational failure and 2 a failed comparison. On zero
still match every total, including pending grants, against the independent
inventory. Check media through nginx and review jobs. For a paired instance,
[run local claim reconciliation](#recover-local-claim-effects) with its
separate credentials, verify restored rights and recheck pending totals.
Disable the offline login after verification. Save a matched baseline
before opening writes. The check cannot authorize routing or detect
data omitted from both inputs.

### Burn-in, rollback and permanent redirects

- **302 decision.** Start web behind the freeze with
  `LEGACY_REDIRECT_STATUS=302` in production web.env. Smoke both origins
  privately, including the [bookmark include](#legacy-bookmarks-on-signbankorg),
  sign-in, private denial, representative searches, files and job fallback.
  Obtain the recorded 302 approval. Open canonical reads first, activate
  only the five prefixes, validate nginx and reload. Check public 302,
  no-store and canonical 200 again. Keep legacy writes closed. Only after
  explicit write release, render without `--freeze`, validate and reload,
  restart worker and timers and confirm an authorized synthetic write,
  its publication and withdrawal.
- **Watch.** Compare the [operational checks](#host-checks-and-monitoring)
  to the pre-switch baseline at activation and throughout the agreed window.
  Include a full export, nightly consumer and telemetry cycle. Stop on access
  leakage, unexpected permanent or broken destinations, reconciliation drift,
  unavailable Login or storage, stale files, stalled jobs or lost rollback
  capability. Investigate spikes in misses, denials and errors against the
  agreed thresholds. Record each go, hold or rollback decision.
- **Rollback.** Reapply the freeze, drain and stop writers, capture the
  post-switch database, files and outstanding jobs. Restore the prior
  signbank.org configuration read-only and a compatible canonical release.
  Keep canonical links working. Resume required jobs from the independent
  path with verified inputs. Compare pre-open and post-freeze copies in
  isolation by stable keys, revisions and checksums. Include new, changed
  and deleted Entries, terms, drafts, media, policies, grants, claim events,
  queued approvals and pending telemetry. Use audit events to cross-check.
  Preserve the newer database where compatible. Otherwise reconcile each
  change into the chosen authoritative store with its owner and validate
  access, counts, files, exports and reports again. No automatic reverse
  importer exists. Keep both sides write-closed on any unresolved change.
  Never restore the baseline over accepted writes or infer safety from
  `additionalEntries` alone. Reopen only one writer after sign-off.
- **301 decision.** After successful burn-in obtain a separate dated approval
  against the reviewed release and results. Only then change production
  web.env to `LEGACY_REDIRECT_STATUS=301`, restart web and repeat the matrix
  and monitoring. Reverting configuration cannot recall cached redirects.
  Maintain canonical targets through future rollbacks. Retire each superseded
  schedule separately after verified reader migration and owner approval.
  Retain the recovery copy and check the next expected refresh.
