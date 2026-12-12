# SignPuddle v1 engineering specification

A visitor follows an old bookmark, finds a sign, and prints or shares it. A writer signs in, edits a sign or passage, recovers work across reauthentication and publishes to a Collection. A Collection administrator controls access, migrates records and exchanges data. An operator can rehearse the entire move on Nexus before changing permanent links.

[ADRs 0001–0008](adr/) and the [glossary](../GLOSSARY.md) govern v1. The [implementation tickets](../.scratch/signpuddle/issues/) follow this specification. Table names, paths, level defaults, interchange formats and reporting metric below are proposed SignPuddle implementation choices. The Login contract follows `~/Office/login/README.md` and its partner examples at `4d55944`. Keep contract tests here and deploy independently.

## Service boundaries

- Run TypeScript on Node.js LTS with Express, Nunjucks and native Debian PostgreSQL. nginx terminates origin traffic, proxies dynamic requests and serves published bytes. One release provides web, worker, scheduled commands and the `signpuddle-import` CLI. Web requests and jobs call the same Collection, Entry, permission, SignWriting and storage operations.
- SignPuddle alone writes its database, including Collection Grants, drafts, session state, search projections and outgoing counts. Login alone owns Global Accounts, credentials, legacy claims, authoritative geography, Site Grants, directory and map. Use OIDC and authenticated service contracts. No shared tables, direct queries into Login or account synchronization. Use compatible, pinned ISO country/subdivision references locally.
- Render all navigation, searches, administration, forms, validation, previews and job status on the server. Enhance the same forms with JS. Use localized errors, labels, keyboard navigation, focus on errors, useful text alongside signs and accessible links for flags. Successful form writes redirect with 303. Reject invalid fields with 422, conflicts with 409 and oversized bodies with 413. Offer sign-in for protected actions, 403 for visible but forbidden actions and indistinguishable 404s for absent or hidden resources.
- Escape untrusted text, use parameterized SQL and restrictive same-origin content policy. Verify CSRF tokens and origin on browser mutations. Keep protocol callbacks on their own validators. Rate-limit sign-in, imports, searches and rendering. Restrict return paths to local routes. Use private, no-store responses for personalized pages, drafts, auth and restricted downloads. Redact query strings, bodies, cookies, authorization headers, sensitive identifiers and SQL parameters in application, proxy and job logs.
- `GET /healthz` pings this instance's database on every request. Return 200 `{"status":"ok"}` or 503 `{"status":"unavailable"}`. Monitor issuer availability, queue age, export freshness, disk and telemetry separately. Public reads survive Login outages.

## Data model

Apply ordered migrations as a schema owner. Run web and worker with only the grants they need. Use UUID primary keys unless a composite key is given, foreign keys for all local references, UTC `timestamptz`, positive integer revisions and database uniqueness for concurrent writes. Keep legacy numbers separate from application IDs and OIDC session IDs. Use a transaction for each logical change.

| Relation | Required data and invariants |
| --- | --- |
| `principals`, `local_accounts` | Unique exact `(issuer, subject)`, cached locale, no replicated email or role. Local only, one account per principal with unique normalized login, Argon2id hash, enabled flag and operator flag. |
| `auth_transactions`, `partner_sessions` | Expiring single-use state digest, browser binding, nonce, PKCE verifier, registration, intent, existing session and local return path. Session by opaque handle with principal, client, verified issuer sessions, original and recent authentication times, mode, activity, token deadlines, credentials, grant cache and closing flag. Follow Login's `db/partner-sessions.sql` semantics including `partner_ended_sessions` keyed by issuer, client, subject and sid. Keep local sessions separate. |
| `collections` | Name, description, kind (dictionary, literature, encyclopedia), language, country, optional matching region, approved icon, optional unique positive `legacy_sgn`, public and registered levels, policy revision, content revision, publication state, archive time. Index active country, region, kind and language. UI Catalogs live in versioned message files with a unique legacy UI ID to locale map. |
| `collection_grants` | Unique `(collection_id, principal_id)`, level, grantor, origin, change time. Index by principal. Retain revocation history. |
| `pending_grants`, `claim_bindings` | Unique pending row per Collection, source and exact legacy username with mapped level and disposition. Unique immutable binding per issuer, source and exact username to a principal, with evidence reference. Many usernames can identify one principal. |
| `entries` | Collection FK, nullable positive `legacy_sid` unique within Collection, optional `sign`, `signtext`, text, source, detail, display attribution, creator and last editor principal when known, original/updated times, revision and tombstone. Index active `(collection_id, updated_at, id)`. Never reuse retired legacy keys. |
| `terms` | Entry FK and ordinal as key, original term, normalized search key and optional language. Index normalized key for equality/prefix and trigram lookup for contains. Preserve source spelling and order. |
| `entry_signs`, `entry_symbols` | Entry, field and sign position identify each canonical sign. Child occurrences add part (sequence or spatial), ordinal, ISWA base, fill, rotation and optional x/y. Index exact sign and symbol tuples back to Entry. Rebuildable from FSW. |
| `alphabet_mappings` | Collection, normalized character and ordinal as key, with an Entry in the same Collection. Unique per character and Entry. Require an active sign and invalidate exports when mappings change. |
| `drafts` | Owner principal, Collection, optional target Entry and base revision, draft revision, bounded form state, timestamps. Index by owner and update time. Independent of session lifetime. |
| `draft_recoveries` | Unique form binding digest, owner, target, base revision, expiry, consumption time and bounded recovery payload. Expire unused bindings, rate-limit submissions and remove recovered copies after confirmation. |
| `media` | Entry FK, unique opaque object key, sniffed MIME, size, SHA-256, display filename, position, uploader, state and timestamps. Unique legacy attachment identity within Entry for replay. |
| `jobs`, `import_rows`, `exports` | Kind, Collection, actor/session where applicable, unique request key, input reference/digest, expected revision, status, lease, attempts, progress, safe error and timestamps. Stage rows by job and row number. Track export generation, revision, paths, sizes and digests per Collection and format. |
| `migration_items`, `audit_events` | Source, entity type and durable source key unique with digest, last imported revision and outcome. Append actor or operator, action, target, revision, result, time and correlation ID for sensitive changes. Keep historical attribution separate from authorization. |
| `activity_events`, `activity_reports` | One contribution per eligible creation keyed by Entry with UTC day, geographic bounds and metric. One report per `(date, geographic_code, site, metric)`, integer count ≥ 0, generation, delivery status and next attempt. No writer fields. |

Lock the session and relevant Collection policy before local writes, then the Entry and draft in consistent order. Compare submitted revisions and recheck deadlines after waiting. Mutate the Entry, ordered terms, search projections, attribution and content revision together. Record audit, eligible activity and export work in that same commit. Tombstones disappear from all reads, searches and new exports. Archive a Collection through the same withdrawal process as making it private. Reject cross-Collection references, including media and draft targets.

## Authentication

Expose sign-in, current principal, session use (interactive or background), recent-authentication challenge and logout behind one adapter. Select at startup, never by request. Nexus requires OIDC. A failed issuer must never enable local login.

### Registration and sign-in

| Environment | Public origin | Trusted issuer | Proposed client ID / registered site | Private logout listener |
| --- | --- | --- | --- | --- |
| Staging | `https://test.signpuddle.org` | `https://login-test.signwriting.org` | `signpuddle-test` / `test.signpuddle.org` | `http://127.0.0.1:3101/oidc/backchannel-logout` |
| Production | `https://signpuddle.org` | `https://login.signwriting.org` | `signpuddle` / `signpuddle.org` | `http://127.0.0.1:3100/oidc/backchannel-logout` |

Register exact HTTPS `<origin>/auth/callback` and `<origin>/signed-out` URIs, a separate secret and the private `backchannelLogoutUri` on each issuer. Confirm these values with the operator. Login's `www.signpuddle.org` example is illustrative. Match the configured `site` literally, set it in trusted client metadata and use the client ID as token audience. Never infer either from Host.

1. Discover `/.well-known/openid-configuration` on the configured HTTPS origin. Require exact issuer equality. Use the discovered authorization, token, UserInfo, JWKS, revocation and end-session endpoints. Use `openid-client` with `enableNonRepudiationChecks` and bounded JWKS refresh for signing-key rotation.
2. Start code flow with `scope=openid profile`, `ui_locales`, random state and nonce, S256 PKCE and the registered redirect URI. Bind these, the verifier, issuer, client and intent to this browser's server-side transaction. Request optional `remember_session` for Login's device choice. Only with registration `allowRenewal: true` request `offline_access` and `prompt=consent` at initial sign-in.
3. Consume the transaction once, compare state and response issuer, exchange the code with original redirect URI, verifier and `client_secret_basic`. Verify ID token RS256 signature, issuer, audience, authorized party where applicable, expiration, issuance time, nonce, `auth_time`, `sid`, `sub` and applicable OIDC bindings. Fetch UserInfo with the server-held access token and require the same subject. Use exact `(iss, sub)` as identity. Login supplies a permanent UUID and `profile` supplies the current `locale`, default English.
4. Open a new session only after validation. Rotate the browser handle and issue a host-only Secure, HttpOnly, SameSite=Lax cookie with Path=/ and no Domain. Keep all tokens server-side. For continued authorization bind the callback to the existing live session, require the same issuer, client and subject, add every verified `sid`, and cap `accessExpiresAt` at the verified ID token's `exp`. Pass this verified authorization as the fourth argument to the equivalent of `PartnerSessions.use`.

### Lifetime and renewal

- ID and access tokens last ten minutes. Login's own session has eight-hour absolute and two-hour idle limits. The application enforces the earlier of original verified `auth_time` + 8 hours and last user activity + 2 hours. Only granted `remember_session` in the authenticated token response selects 7 days and 24 hours. Absent scope means default. Use a browser-session cookie by default and cap persistence at remaining absolute lifetime for remembered sessions.
- Check both limits before every use. Only live interactive activity advances idle time. Preserve the original start, device choice and activity through silent authorization. Token exchanges, UserInfo, polling and background work cannot prolong the session. Bind step-up to that session with native `max_age=900`, validate using `maxAge: 900`, and at commit require `0 ≤ now − auth_time ≤ 900` seconds. Preserve the original absolute deadline and repeat authorization after step-up.
- Follow Login's `src/partner/sessions.ts` open/use/close behavior in this database. With renewal granted, serialize expired-token exchange under PostgreSQL `SELECT ... FOR UPDATE`, reread after locking and rotate once. Use `client_secret_basic`, Unix seconds for `first_activity` when pending and `last_activity`, and `user_active=1` only for interactive use (`0` for background). Validate the replacement identity, expiry and successor refresh token. Commit updated credentials and clear reported activity together.
- Encrypt refresh tokens with AES-256-GCM, fresh nonce and authenticated session/issuer/client/subject binding. Load `PARTNER_TOKEN_KEY` (32 random bytes, unpadded base64url) from a mode-600 file outside git shared only by workers of that instance. A lost rotation response or `invalid_grant` can require sign-in. Never loop on a consumed token. Without renewal use session-bound code authorization when needed. Expired sessions require a new sign-in.

### Logout

End local access immediately on CSRF-protected logout. Mark closing, discard grant cache, clear the cookie and revoke renewal credentials through discovery. Retry failed revocation with the same disabled handle. Redirect through the end-session endpoint with registered post-logout URI and client ID or ID token hint.

Accept form-encoded `POST /oidc/backchannel-logout` with `logout_token` only at the registered loopback endpoint. Deny that path at every public proxy. Match Login's `partnerLogout` per trusted registration. Verify RS256, `typ=logout+jwt`, issuer, audience, `exp`, `iat` (maximum age two minutes), nonempty `jti`, `sub` and `sid`, object event `http://schemas.openid.net/event/backchannel-logout` in `events` and absence of nonce. Serialize against sign-in and continued authorization by sid. Record the ended tuple for ten minutes to reject late callbacks. Delete all matching sessions including additional sids, caches and credentials, preserving drafts.

Return 200 even on valid duplicate delivery, 400 on invalid tokens and 503 on transient key or storage failure. Login retries transient failures after one and five seconds.

### Standalone mode

Independent installations may configure their own trusted OIDC registration or `AUTH_MODE=local`. In local mode an operator provisions, disables and resets accounts through a local CLI with secret input off argv. Use Argon2id, generic failures, throttling and session invalidation on reset or disable. Assign an immutable local UUID under an installation-specific issuer namespace. Use the same browser, draft, default lifetime and Collection policy checks, prompt for the local password for recent authentication and bootstrap the first administrator explicitly. No remote sync, automatic claim binding, Login logout or telemetry in local mode.

## Authorization

All routes, counts, files, previews and jobs evaluate policy on the server. Use stored Collection geography, identity and revision. Never accept authority from form fields, embedded editors or filenames.

### Collection levels

Use cumulative local levels. Level 0 grants nothing. Use the highest level among applicable defaults and explicit Collection Grants. Anonymous visitors receive `public_level` (none or view). Signed-in users also receive `registered_level` (none through edit, default none) and their exact Collection Grant. Public means anonymous view. A private Collection requires both defaults to be none and an explicit grant for content. Import uncertain policies closed and flag them for review.

| Minimum level | Additional operations |
| --- | --- |
| 1 · view | Browse, search, view media, use tools with this content and download CSV/JSON |
| 2 · add | Create an Entry and attach its initial media |
| 3 · edit | Revise Entries, terms and attachments |
| 4 · manage | Remove Entries, maintain descriptive metadata, request export refresh |
| 5 · admin | Change access, grants, geography and visibility, import data or archive |

Require recent authentication for administrative actions including access and grant changes, bulk import approval and destructive deletes. Audit old/new policy and actor. Protect the last Collection administrator from accidental removal. A fresh, applicable **global admin** can create a Collection and recover administration by explicitly granting access, with an audit trail. The local installation operator has the corresponding recovery action. Keep private content behind a Collection Grant even during recovery. Country and region admins have no automatic Collection access.

### Site Grants

Validate the entire UserInfo `site_grants` array. An empty array conveys no site authority. Each object has exactly one role from `view|add|edit|manage|admin`, a `site` equal to the registered site or `*` to be applicable, and a scope. Global omits geography, country includes alpha-2 `country` only, region includes the parent and its full ISO 3166-2 `region`. For example, `{"scope":"region","site":"signpuddle.org","role":"edit","country":"US","region":"US-CA"}`. Ignore other sites. Match the **exact** required Site Grant role. Global covers all locations, country includes its subdivisions, region covers only that subdivision. No geographic scope covers a global operation.

- Follow `PartnerSessions.readSiteGrants(handle)` for UI and ordinary reads. Limit the cache to 45 seconds per session, subject and site, bounded by access and session deadlines. Drop it on closure. Check Collection Grants locally on each request.
- Ordinary Collection writes need a live session and the local action level. For privileged OIDC mutations fetch fresh subject-matched UserInfo immediately before applying the change. For site-authorized actions use `authorizeSiteWrite(handle, requiredRole, resourceGeography, recentAuthRequired)` semantics. Creation and fallback administration require global `admin`. A write requiring both site and Collection authority, as in Login's writer fixture, must pass both checks. Do not require a geographic appointment merely to contribute to a Collection.
- A UserInfo Bearer `invalid_token` (`PartnerAuthorizationRequired`) starts session-bound code authorization and a fresh check. Other validation errors or outages defer the mutation. Explicit denial leaves state unchanged. After any external check, lock the live session and local permissions, confirm deadlines, actor, policy and target version again, then commit immediately. Roll back on logout, expiry, stale geography or revocation. Avoid holding resource locks during external calls.

## Browse and SignWriting

Use `/:locale/`, `/:locale/collections/:cid` and `/:locale/collections/:cid/entries/:eid` with stable IDs. Keep health, auth, service endpoints and static assets unprefixed. Honor explicit supported BCP 47 prefixes first, then signed-in locale, browser preferences and English for an unprefixed visit. Translate legacy UI IDs through the UI Catalog map. Fall back by message from regional variant to base language to English. Render `lang` and `dir`, support RTL, and preserve the destination and safe filters when switching locale. Keep sign language independent of interface locale.

Browse flags with country names, region, language, Collection type, icon and authorized counts. Link a Collection to its paged Entries, searches, tools, exports and permitted administration. Show signs, ordered terms, text, source, detail, media, public attribution and timestamps. Use shareable canonical links. Exclude internal identity keys, draft payloads and private data from public output.

### FSW boundary

Use pinned `@sutton-signwriting/core` for parsing, conversion, serialization and query semantics. Accept one complete sign in `sign` and an ordered passage with lanes and punctuation in `signtext`. Require at least one for a new Entry. Preserve sequences, coordinates, symbol variants and valid layout. Validate the entire input including trailing bytes, symbol inventory, coordinates and configured length/complexity limits. Keep presentation settings separate. Reject malformed or mixed encodings with field or row errors.

Default all interfaces to FSW. Only explicit SWU paste, labeled import, conversion preview and copy/download controls convert at the boundary. Convert to validated FSW before persistence or indexing, including editor output. Keep unfinished raw form input isolated in private draft state. Never scan prose for implicit conversion. Generate SVG and PNG server-side with `@sutton-signwriting/font-db` from validated inputs. Limit pixel area, symbol count and work time. Allowlist style values and return safe generated markup. Include FSW and accessible labels when rendering fails.

### Search

Provide bookmarkable GET forms under `/:locale/collections/:cid/search`. Preserve mode, query and filters during pagination and drilldown. Bound page size, term length, query complexity and execution time. Use deterministic ordering with Entry ID as final tie-breaker. Apply Collection visibility and tombstones **before** matching, counts, suggestions and paging. Return distinct Entries with matching terms or sign positions. Report invalid or too-broad queries explicitly.

| Mode | Behavior |
| --- | --- |
| Word | Normalize Unicode to NFC, case-fold and trim for literal exact, prefix or contains matches on terms. Escape wildcards. Rank exact before prefix before contains. |
| Symbol | Select ISWA base and optionally fill/rotation. Match indexed occurrences with sequence/spatial choice. |
| Sign | Paste or construct a sign. Offer canonical equality and structural search via `fswquery.fsw2query` with sequence, variant and location options. |
| Query | Parse complete FSW queries with `fswquery`. Support ranges, wildcards, temporal order and coordinate variance. Use indexed candidate sets then evaluate against individual signs with core. Never join matches across sign boundaries or accept arbitrary regex/SQL. |
| Frequency | Count spatial occurrences by base or full symbol within current results, with separate distinct Entry counts. Repeats contribute to frequency. Keep sequence counts separate. |
| Drilldown | Navigate group → base → fill → rotation → matching Entries with counts, breadcrumbs and removable constraints. Retain prior filters and provide a path back to the same result page. |

Test indexed matches against a small reference scan. Reindex by Collection after a library upgrade and compare results before replacing the active projection.

## Writing and tools

### Drafts and saves

Provide server-rendered create, edit, preview, save draft, resume, publish, cancel and confirmed delete forms. Persist a draft independently of the session, keyed to the exact owner and target. Compare draft revisions across tabs. Save before initiating a challenge. Enhance with debounced autosave and an explicit saved/unsaved indication. Do not place draft content in URLs, browser persistent storage, logs or Login requests.

For an expired-session submission, use a bounded, single-use server-issued form binding to the original writer and target. Hold submitted fields privately for that writer pending reauthentication, without reading or replacing the saved draft, renewing access or mutating the Collection. Reject missing or forged bindings. On return show recoverable versions only to the same verified identity. A different account or issuer sees none of the work, even in the same browser. Email, locale and profile changes do not affect ownership. Keep drafts through token, issuer and application expiry, logout and restart.

On explicit save, revalidate FSW, current Collection permission, applicable fresh Site Grants and both draft and Entry revisions. Consume only the saved revision with the successful Entry commit. On conflict, revoked access or outage retain the writer's work, explain the outcome and offer retry or reconciliation without disclosing restricted current content. Confirmation is required to discard a draft.

### Tools

Expose localized tool forms through `/:locale/collections/:cid/tools/:tool`. Tools can preview without publishing. All writes go through the draft and Entry path. Use the modern TypeScript SignMaker and `sgnw-components` as progressive enhancements over plain FSW textareas. Self-host assets. If embedding, check exact frame origin, source and message shape. A change or save message updates form state only.

| Tool | Observable result |
| --- | --- |
| SignMaker | Load or create a sign, pick and position symbols, change fill/rotation, edit the sequence, preview, accept or cancel without losing the original. |
| SignText | Compose, insert, reorder, revise or remove signs, lanes and punctuation. Round-trip a passage through SignMaker one sign at a time. |
| Translate | Match normalized words and phrases against visible dictionary terms, longest phrase first. Show alternatives, allow corrections and mark unresolved words before handing an ordered passage to SignText. |
| Fingerspeller | Admins map characters to ordered sign alternatives from their Collection. Use a selected readable alphabet mapping, preserve order and spacing, offer alternatives and identify unmapped characters. Allow substitution into Translate or SignText. |
| ColumnMaker | Flow a passage into printable columns with bounded height, width, spacing, lanes and page breaks. Preserve order and warn about overflow. |
| Customize | Validate scale, padding, colors and background, preview and download SVG/PNG or print HTML. Keep display choices separate from canonical signs. |

V1 uses share links and browser printing. Exclude SignMail, server PDF generation, SPML writes and nightly SQLite/SPML or executable JavaScript rebuilds.

## Media and publication

Stream PNG, GIF, JPG/JPEG up to 10 MB and MP4 up to 50 MB to private staging outside the release. Enforce byte limits while reading, sniff content, check type and extension, reject malformed files and ignore user paths. Use generated keys and a local storage adapter with stage, put, open/range, publish, withdraw and delete operations portable to S3. Only expose completed objects after rechecking attachment rights. Reconcile abandoned uploads, failed transactions and orphan bytes.

nginx serves only the public projection of ready media and complete exports. Give nginx read-only access to that tree with listing and execution disabled. Store originals, job inputs, temporary builds and private bytes outside its root. Authorize private media on every GET, HEAD and Range request through Express, including parent Entry checks. Stream with correct length, MIME, nosniff, safe disposition and 206/416 handling for video. Denied requests reveal no size or range information.

Serialize publication and withdrawal by Collection. Recheck visibility, active state and expected revision immediately before switching files. On deletion or public-to-private change withdraw affected public paths and stale exports **before** committing restricted visibility. Disable shared caching for revocable paths, purge any existing caches and prevent reopening old generation URLs. Fail closed on withdrawal errors. Recover crashes by reconciling disk against database policy. A stale job may never republish a hidden Collection. Publish only after public access is committed. Previously downloaded copies cannot be recalled.

## Jobs and interchange

Use a PostgreSQL queue with idempotency keys, transactional enqueue, bounded worker concurrency, leased claims via `FOR UPDATE SKIP LOCKED`, heartbeats and recovery of expired leases. Track queued, running, awaiting authorization, succeeded and failed states. Retry transient failures with bounded backoff. Prevent an expired worker from committing after takeover. Expose owner/admin-only progress, counts, sanitized row errors and retry controls via plain HTML. Clean up temporary inputs and failed builds after a documented retention period. Background activity never advances a user's idle clock.

### Legacy migration

Run `signpuddle-import` offline against read-only legacy snapshots. Support dry run, per-Collection selection, apply, resumable checkpoints and reconciliation. Read legacy Collection metadata, Entry records, terms, UI messages and attached files from approved XML/SPML or SQLite snapshots. Disable external entities and never execute PHP. Preserve numeric `sgn` and Collection-scoped `sid`, original attribution and dates. Convert UI puddles to reviewed catalog seeds and record their locale map. Validate FSW and media via normal boundaries. Quarantine invalid, duplicate or ambiguous rows with safe references and totals.

Read only the authorized `puddleuser(puddle,user,security)` mapping projection for pending grants. Map `sgnN` and exact username, integers 0–5 to the levels above. Zero supplies no grant. No credential or user-table import. Never put real legacy records, email, usernames or hashes in git, tracker, logs, staging or tests. Use synthetic inputs there. Keep production migration material outside the checkout with restricted access. Never write to backups.

Key replay by source and durable entity identity. Skip identical digests, update changed source records only if the imported revision remains unchanged locally, and flag conflicts. Reconcile source, accepted, skipped, rejected, attachment checksums and pending grant totals. Keep partial Collections unpublished until validated.

### Legacy claim handoff

Login owns password proof, email recovery and conflict review.

**Login integration dependency**

Login's current README and partner UserInfo contract expose no verified username list or claim notification. Do not infer claims from `site_grants`, handles, email or browser input. Arrange a Login-owned authenticated handoff before enabling automatic binding. A proposed minimum record is issuer, source `sp20`, exact legacy username, verified subject and stable evidence reference. Agree transport, authenticity, replay and backfill with Login.

Upon verified delivery, transactionally resolve pending grants to that issuer and subject, audit each resolution and support claims arriving before or after migration. Replays cannot restore revoked grants. Quarantine conflicting owners or conflicting local overrides. Unverified rows confer zero access. Prove the consumer with a synthetic provider while the handoff is pending. Production activation requires end-to-end evidence.

### Web import

Offer Collection admins UTF-8 CSV and JSON upload with explicit encoding choice, a 50 MB file cap and bounded rows and fields. Stream to private storage, enqueue and respond 202 with a status link within Cloudflare's 100-second window. Keep request bodies including multipart overhead below 100 MB. Validate in the worker, report row/field errors and show a preview with insert/update totals. Require explicit approval of the staged digest and revision. Recheck admin, session, recent authentication and fresh authority at application. Pause for reauthorization on expiry. Apply the validated batch atomically or leave the Collection unchanged. Never trust imported owner, level, media path or Collection fields.

Use a versioned v1 interchange contract shared with export. JSON contains `version`, `collection`, `encoding` and ordered `entries`. CSV uses a header and quoted fields with doubled quotes and embedded newlines. Each row carries `version,encoding,id,legacy_sid,sign,signtext,terms,text,source,detail,attribution,created_at,updated_at,media`. Encode ordered terms and media descriptors as JSON cells. Use ISO UTC timestamps and empty CSV fields for absent optional scalars. Keep provenance and attachment descriptors informational on web import. Do not fetch URLs. Protect spreadsheet consumers with reversible escaping of formula-leading text. Test lossless decode of quotes, Unicode, newlines and leading apostrophes.

Default to create with new IDs. Explicit update mode accepts existing target-Collection IDs only and rejects duplicate, missing or foreign IDs. Legacy identifiers are CLI-owned. Deduplicate retries by Collection, operation and submission key. Return an unambiguous result after a lost response.

### Exports

Coalesce work on public content changes and allow a manual refresh. Read a consistent snapshot ordered by Entry ID. Generate matching FSW CSV and JSON plus SignMaker dictionary and alphabet JSON for configured Collections. Proposed v1 SignMaker payloads contain version, Collection ID, language and ordered mappings from terms or alphabet characters to arrays of canonical signs. Retain alternatives, test with the actual consuming adapter and document the mapping source per alphabet. Exclude credentials, principal keys, permissions, pending grants, drafts and private storage references.

Write and verify a complete generation on the destination filesystem, then atomically switch the public directory pointer under the publication lock. Serve stable `/exports/:cid/entries.csv`, `entries.json`, `dictionary.json` and `alphabet.json` where applicable. Expose revision, timestamp and checksums. Leave the last complete eligible generation available during rebuilds and on failure. Requeue superseded revisions. Never expose staging paths.

For private Collections stream CSV/JSON on demand from an authorized snapshot with no-store. If generation risks the origin timeout, prepare asynchronously in private storage and reauthorize each download. Expire temporary results and reject changed policy or withdrawn access. No private static URL or public SignMaker feed. Keep large transfers within proxy limits using bounded parts where needed.

## Legacy redirects

At `signbank.org` route GET and HEAD for exactly `/sp20/`, `/signpuddle2.0/`, `/SignPuddle2.0/`, `/signpuddle1.6/` and `/SignPuddle1.6/` to one resolver. Preserve path case and query through the internal proxy. Keep unrelated paths untouched. Resolve against imported keys, allowlisted paths and parameters. Never forward credentials, arbitrary query strings, target hosts or legacy write actions.

| Input | Canonical destination on the configured SignPuddle origin |
| --- | --- |
| Prefix root or `index.php` | Localized browse, or Collection when `sgn` is present |
| `canvas.php`, `doc.php` or recognized Entry link | Entry by `(sgn,sid)`. A bare `sid` must identify exactly one unambiguous target across the source. |
| `searchword.php`, `searchquery.php` | Collection search with corresponding mode and validated, translated search parameters |
| `signmaker.php`, `signtext.php` | Corresponding tool in Collection context, with resolved Entry when given. Apply normal edit checks at destination. |
| `dictionary.php`, `alphabet.php` | Corresponding available public JSON download |

Map `ui` to BCP 47, falling back to English for missing or unknown UI. Parse positive decimal IDs strictly. Reject duplicate keys, conflicting or missing required IDs, removed, ambiguous or nonpublic targets with a localized helpful 404 and browse/sign-in links. Avoid disclosing private existence. Example using invented mappings, `/SignPuddle1.6/canvas.php?ui=7&sgn=42&sid=9` resolves in one hop to `https://signpuddle.org/pt-BR/collections/<cid>/entries/<eid>` when UI 7 maps to Brazilian Portuguese. Start with configurable 302 and no-store across all five prefixes. Enable 301 only after the cutover gates below.

## Activity Telemetry

Propose registering `new_signs` for each environment. Count one new public Entry with a single-sign field per interactive creation, including an Entry also containing a passage. Exclude edits, drafts, bulk loads, private work and retries. Use Collection geography at creation, independent of writer location. Skip and count missing geography locally. Bucket by UTC calendar day [00:00, next 00:00). Each event belongs to one additive metric. Include each subdivision event once in its country total and once in its own subdivision report. Never sum those two levels together.

After midnight UTC a systemd timer builds durable reports for completed days and retries unacknowledged work. Send one HTTPS request per key to the matching Login origin. Register the exact site and metric allowlist with Login. Metric names match `^[a-z][a-z0-9_-]{0,63}$`. Use a dedicated site-bound token generated from 32 random bytes as hex in mode-600 configuration outside git. Login keeps the lowercase SHA-256 digest of the token text. Never send an end-user token.

```http
POST /api/activity-telemetry HTTP/1.1
Host: login.signwriting.org
Authorization: Bearer <service-token>
Content-Type: application/json

{"date":"2026-12-11","geographicCode":"BR-SP","site":"signpuddle.org","metric":"new_signs","count":42}
```

Keep the JSON body within 4 KiB. Send exactly five fields with a valid ISO country or subdivision code and exact nonnegative integer JSON number. No identifiers or raw events. HTTP 204 acknowledges replacement at `(date, geographicCode, site, metric)`. Resend full corrected totals, including zero for disappearing groups. Serialize deliveries per key and acknowledge only the sent generation. Recover missed days after downtime. Retry timeouts, 429 and 5xx with backoff. Surface 401 credentials, 403 site mismatch and 422 invalid report for operator correction without a tight retry loop. Treat 400, 413 and 415 as request errors. Keep staging reports synthetic and isolated.

## Nexus deployment

| Instance | systemd identity | PostgreSQL database | Loopback web port |
| --- | --- | --- | --- |
| test.signpuddle.org | `svc-signpuddle-test` | `signpuddle_test` | 3101 |
| signpuddle.org | `svc-signpuddle` | `signpuddle` | 3100 |

1. Install separate immutable releases under `/opt/signpuddle/{staging,production}`. Build from lockfile with Node LTS, run typecheck and tests, then migrate with a dedicated owner and verify non-owner runtime permissions. Bind native PostgreSQL to socket or loopback. Use a separate staging cluster for outage tests. Never share databases, cookies, issuer signing keys, client secrets, token keys, service credentials, data directories or queues.
2. Use dedicated non-login users, web and worker units plus timers. Set `ProtectSystem=strict`, `PrivateTmp=true`, `NoNewPrivileges=true`, explicit `MemoryMax`, bounded pools and writable paths only under the instance's `/var/lib/signpuddle` subtree. Separate storage from SFTP users. Load mode-600 `EnvironmentFile=` configuration under `/etc/signpuddle/<instance>/`. Verify key rotation, restart and recovery without printing values.
3. Bind Express to `127.0.0.1` only, trust exactly `127.0.0.1` and have nginx overwrite Host, scheme and forwarded IP from trusted ingress. Restrict public ingress to Cloudflare with Full (strict) and Authenticated Origin Pulls or the approved Tunnel. Preserve public HTTPS origins. Reject public back-channel paths and bypass edge caching for sensitive routes. Check `nginx -t` before reload.
4. Gate the whole staging hostname, including static paths, with Cloudflare Access and `X-Robots-Tag: noindex, nofollow`. Use staging-only Access credentials for server requests to gated login-test, scoped to that origin, preserving Bearer/Basic protocol headers. Strip gate credentials at the proxy. Exercise both gated sites with a synthetic browser and signed-in partner. Keep staging out of production DNS changes and legacy jobs.
5. Monitor health, worker failures, queue delay, disk usage, grant-check failures, redirect misses and report delivery without payloads. Nightly custom-format PostgreSQL dumps to protected storage on imac-linux need matching media snapshots and separate key custody. Restore into isolation, invalidate restored sessions, reconcile publications/jobs and verify checksums before serving. Never alter legacy backup trees.

## Verification and cutover

- Use synthetic fixtures only. Exercise disposable PostgreSQL with production-like permissions, controllable clocks, isolated issuers, real HTTP, browser tests with JS on and off, storage failure injection and nginx path tests. Verify cross-issuer and cross-Collection denial alongside every positive path. Record commands, outcomes and remaining live checks in tickets.
- Rehearse on staging first. Prove Login password claim, email recovery and conflict review through to correct Collection binding. Verify all five prefix families including collisions, missing targets and private cases. Complete a public and private CSV/JSON cycle, SignMaker consumption, withdrawal, telemetry replacement, restart, signing-key rotation and database outage/recovery. Do not declare readiness on synthetic consumer tests alone.
- Inventory and coordinate retirement of `daily-swserver.sh`, per-puddle SQLite, SPML and old dictionary/alphabet JS consumers. Redirects can interrupt the legacy fetch even at 302. Preserve a rollback copy and a working legacy job path before switching. Freeze legacy writes, take final snapshots, run idempotent delta import, reconcile counts and files, publish replacements and smoke-test before admitting writes.
- Start burn-in with 302. Monitor missing destinations, sign-in, data integrity, exports and worker health. On failure stop new writes, restore previous routing and compatible release, reconcile any accepted changes before reopening and resume required legacy jobs. Require recorded operator approval after all gates and burn-in before 301. Cached permanent redirects may survive rollback. Keep canonical targets working and retire superseded jobs only after verifying replacement consumers.
