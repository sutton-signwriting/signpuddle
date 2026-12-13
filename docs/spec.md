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

## Collection Write Authorization Refactor

**Status:** ready-for-agent

### Problem Statement

A writer can lose access while an upload streams, a draft can change during sign-in, and an administrator's confirmation can expire while waiting for a lock. Each workflow currently decides when to lock, compare revisions and recheck the session. A missed or late check can overwrite newer work or withdraw public files even if the database rolls back.

### Solution

Use Collection Write Authorization for every in-scope change to an existing Collection. Check current access and versions under lock, then confirm the session immediately before the first change. Keep private work recoverable when publication fails and give the same response to the same conflict across forms and jobs.

### User Stories

1. As a visitor, I want hidden and missing targets to look alike, so that private Collections stay private.
2. As a contributor, I want a clear denial when I can view but cannot change a Collection, so that I know when to request access.
3. As a writer, I want to save unfinished work before a challenge, so that I can resume it after signing back in.
4. As a writer using two tabs, I want stale saves, version choices and publications rejected, so that I keep the newer draft.
5. As an editor, I want publication to consume only the approved draft revision, so that a concurrent edit survives.
6. As a manager, I want deletion to check the Entry revision and recent sign-in after waiting, so that a failed request leaves public files available.
7. As a Collection administrator, I want changes to settings and grants checked against current policy, so that an old form cannot undo a newer decision.
8. As a global administrator or local operator, I want to recover an orphaned Collection through an audited self-grant, so that administration can resume without exposing private content beforehand.
9. As a media contributor, I want attachment rights checked again after streaming, so that revoked access cannot publish bytes.
10. As an importer, I want the upload and its job saved together, so that a failed submission leaves no orphan input.
11. As an approver, I want only the reviewed batch applied to the reviewed Collection revision, so that a stale preview cannot overwrite changes.
12. As an administrator, I want the worker to pause if my authorization expires, so that I can confirm again without a partial import.

### Implementation Decisions

Keep the [auth adapter](adr/0003-auth-oidc-and-local-adapter.md) and [Collection permission boundaries](adr/0004-collection-permissions-and-grants.md). The shared module owns the following sequence for each write.

1. Enter `sessions.write(...)` with the actor and existing `ordinary`, `site` or `privileged` check. Leave identity, fresh subject-matched OIDC UserInfo, recent authentication and final deadline checks with the adapter. Finish external checks before holding resource locks. Local mode stays independent.
2. On the session's transaction client, lock the Collection `FOR UPDATE`, then reload the actor's `CollectionPolicySnapshot` in a separate read after the wait.
3. Check the required cumulative Collection level. For actions subject to `require_site_grant`, also check a fresh Site Grant for the exact role and stored geography. A country or region appointment never confers private access. Explicit `recover` mode checks `authority.canCreateAndRecover` in place of a Collection Grant and follows the same remaining steps.
4. Compare the locked policy with the earlier snapshot and any submitted revision. Centralize comparisons of `policy_revision`, `require_site_grant`, `country` and `region`. Compare `content_revision` only when pinned by an import. Never treat an unpinned content change as a policy conflict.
5. Run the optional caller hook `prepare(ctx)` with the transaction client, locked snapshot and authority. Lock the Entry before its draft, or the import job after the Collection. Verify row revisions and pass prepared state forward without mutations or withdrawal.
6. The module owns and awaits `recheck()` after all waits and revision checks. Only success invokes the caller's `commit(ctx)` on that client. Keep withdrawal inside this callback before committing restricted visibility, and publish public files after database commit.

Return **404** for absent or hidden targets and no view access, **403** for visible targets with insufficient level or a missing required Site Grant, and **409** for policy, pinned content or row drift before `recheck()`. Preserve non-disclosure first. A changed grant requirement or geography during authorization is drift (409), even if the old grant no longer matches. Preserve session challenges, worker pause and rollback behavior.

| Workflow | Authorization and transaction boundary |
| --- | --- |
| Collection administration | Use privileged writes for metadata and export refresh (`manage`), policy, grants, alphabet and archive (`admin`), and explicit recovery. Preserve last-admin protection and audit the recovery grant before exposing private content. |
| Drafts and Entries | Use ordinary writes for saves, autosave, reconciliation and version selection or discard. Share target locking across these and publication. Save the draft independently before publishing. Publish with `add` or `edit` and the required Site Grant when configured. Delete with privileged `manage`. Consume only the matching draft on successful publication. |
| Entry media | Preserve the creator's initial `add` exception, otherwise require `edit`. Check upload rights before private staging and again for attachment or replacement. Deletion remains privileged. |
| Import upload | Stream private chunks first. Only `ordinary` writes may accept a caller-supplied `PoolClient`. Reauthorize Collection `admin` and enqueue on that client so the outer transaction commits or rolls back both chunks and job. |
| Import approval and worker apply | Independently authorize privileged `admin` writes with fresh applicable Site Grants, pin the preview's policy and content revisions, then verify the locked job, digest and state. Preserve retries, idempotent receipts, lease ownership and all-or-nothing application. |

Provide a companion preflight helper for the writer's pre-publication snapshot and media uploads. Release locks before streaming or contacting Login. A preflight snapshot supplies expected values only. Repeat authorization in the final write.

### Testing Decisions

Keep all integration suites green, including `admin.test.js`, `writer.test.js`, `media.test.js` and `web-import.test.js`. Exercise real forms, persisted state, storage effects and worker outcomes with synthetic data. Add one shared contract suite, `test/write-auth.test.js`, using disposable PostgreSQL and a controllable `SessionStore` stub. Observe lock waits, callback order and durable effects through the public contract.

- Hold a lock, change access or a revision, then release it. Verify the reloaded policy, 404 versus 403, exact Site Grant role and geography, and authorized and denied recovery.
- Vary each policy field, pinned content and workflow row revision independently. Assert 409 before either recheck or commit. Verify unpinned content changes can proceed.
- Expire confirmation or the session at recheck. Assert no commit callback, database mutation or `withdraw` call and an intact draft. On success observe preparation, recheck and commit in order.
- Supply an ordinary transaction client and prove visibility and rollback of both input and job from a second connection.

### Out of Scope

Creating a Collection has no Collection row to lock and retains its site-level `canCreateAndRecover` check. Private export enqueue remains a `view`-level read. Neither path moves into this module.

### Further Notes

The [local tickets](../.scratch/signpuddle/issues/) split adoption by workflow. Steve will review the spec and ticket breakdown before implementation.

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

## Browse Navigation and Return Destinations Refactor

**Status:** ready-for-agent

### Problem Statement

A reader can spend several pages narrowing a search or open a tool for a specific Entry. Changing the interface language or signing in should keep that work in view. Today the page, its links and the authentication adapters describe valid destinations separately. They can disagree about which query values survive or where a writer or administrator can safely resume after confirming their identity.

### Solution

Use one Localized Destination to build links, change the UI locale and decide where authentication may return the browser. Readers keep the same Collection, Entry or search state. Writers and administrators return to the appropriate page to review their next action. Every link and form works with JavaScript disabled.

### User Stories

1. As a visitor, I want an unprefixed link to open in my preferred UI locale, so that I can read the page immediately.
2. As a reader, I want an explicit locale to survive sign-in, so that my account preference does not override the link I chose.
3. As a visitor, I want to switch languages on a filtered page of Collections, so that I can continue browsing the same list.
4. As a reader, I want to share an Entry or return to a page of Entries, so that I can find the same material again.
5. As a reader, I want hidden and absent Entries to offer the same navigation, so that private records stay private.
6. As a reader, I want my full Unicode word, match mode and result page after sign-in, so that I can resume a long search.
7. As a researcher, I want symbol options, structural sign choices and FSW queries to survive language changes, so that the results keep their meaning.
8. As a researcher, I want to follow frequency breadcrumbs and return to my original results page, so that I can explore a symbol without losing my place.
9. As a writer, I want to resume SignMaker or SignText with the selected Entry, so that I can keep working from the same source.
10. As a reader, I want Customize and ColumnMaker to retain the correct Entry, so that I can print the sign or passage I chose.
11. As a translator, I want to pass a passage to SignText or a draft privately, so that my input stays out of shared links.
12. As a writer, I want sign-in to return me to my drafts or editor, so that I can recover work under my own account.
13. As a manager, I want confirmation to return me to the Entry or its deletion form, so that I can review the change before submitting it.
14. As an administrator, I want to resume Collection creation, administration, recovery or a specific import after step-up, so that I can finish the intended task.
15. As a standalone operator, I want local password confirmation to enforce the same destination restrictions as OIDC step-up, so that switching authentication modes keeps returns predictable.
16. As a visitor, I want SignPuddle to reject a forged return link, so that signing in cannot send me to another site.

### Implementation Decisions

Deepen the existing browse paths module into one localized navigation module. Give callers operations to recognize a destination, build its canonical local URL, switch its locale and check return eligibility by authentication intent. Keep route shapes, UUID checks, supported locales, tool capabilities, query selection and encoding together. A generated page URL must parse back to the same destination. Switching locale changes only the UI prefix on that canonical URL.

| Destination | State carried by navigation |
| --- | --- |
| Browse, Collection and Entry | Preserve country, region, language, kind and page on the Collection list, page on a Collection and stable IDs on an Entry. Omit the default first page. Keep relative locale switches on missing pages so hidden and absent responses remain indistinguishable. |
| Search and frequency | Carry the original word and mode, symbol fill, rotation and part, sign mode and flags, or FSW query as applicable. Preserve the current page and distinguish it from the originating results page. Keep frequency view, spatial or sequence focus, breadcrumbs, removal, clear and back links consistent. Reuse the search workflows’ validation of terms, patterns and constraints. |
| Tools | Recognize SignMaker, SignText, Customize, ColumnMaker, Translate and Fingerspeller. Only the first four accept one optional Entry UUID via `?entry=`. Associate Customize with a sign and ColumnMaker with a passage. Use the same tool model for dispatch, links and translation handoff. Retire the separate tool predicates. |
| Writer and administrator pages | Build drafts, new Entry, edit, delete, Collection creation, administration, recovery, import list and individual import URLs from their required IDs. Keep form bodies, draft bindings, preview input and credentials out of destinations. |

Use the module in browse handlers and server-rendered templates wherever links, form actions, pagination, redirects or sign-in links repeat route or query rules. Keep display anchors on the links that need them. Exclude POST-only actions, image URLs and fragments from authentication returns. Workflows retain permission checks, search execution, frequency counts, Entry lookup and preview rendering, translation, display options and output.

Honor the existing [locale selection and UI Catalog fallback](#browse-and-signwriting). Accept unprefixed browse, Collection, Entry and search links where supported. Resolve the locale before emitting the localized URL. Drop unrelated parameters when rebuilding ordinary links. Keep localized validation errors for invalid submissions. Encode query values once at each URL boundary, including a destination nested in `returnTo`. Preserve the 2,048-character limit for browse, Collection and Entry return paths and the 2,560-character search limit. A word of 256 UTF-16 code units can occupy 2,304 characters after percent encoding.

Apply the following rules before redirecting. Recognition never grants access or repeats a write.

| Intent | Eligible returns |
| --- | --- |
| Ordinary sign-in, OIDC and local | Default to the root. Allow browse, Collection, Entry and search destinations, plus localized tools, drafts, Entry creation, edit and delete, the imports list and a specific import. Keep explicit locales. Resolve unprefixed returns using the adapter’s existing locale choice. Collection creation, administration and recovery remain outside ordinary sign-in. |
| Step-up, OIDC and local | Allow the session page or a query-free, explicitly localized Collection creation, admin or recovery page, individual import job, Entry detail for media, or Entry deletion confirmation. Exclude the imports list, editors, searches and tools. Keep the OIDC session form bound to the session page and workflow challenges bound to server-selected destinations. Validate the local password form’s return value on submission. |
| Silent OIDC continuation | Keep the server-selected session, filtered browse list, writer, administration, media and import returns. Append `continued=1` once, preserving existing query values and background activity semantics. Keep the existing session fallback on issuer error. |

Reject unsafe return input with 400 and no redirect. Check the entire target, including unsupported locales, invalid IDs, unknown routes, disallowed or repeated keys, extra delimiters and overlong input. Reject absolute and network-path URLs, path separator tricks, backslashes, fragments, control-character injection and protocol endpoints. Keep valid encoded search text as data. Never copy arbitrary request parameters into a return URL. Keep OIDC transaction binding and callback checks, local password verification, session freshness, CSRF and [Collection Write Authorization](#collection-write-authorization-refactor) with their existing owners.

### Testing Decisions

Add one focused contract suite, `test/navigation.test.js`. Exercise public operations with synthetic destinations. Assert exact URLs, parsed meaning, locale changes and eligibility by intent. Avoid assertions about internal regular expressions, helper calls or template structure.

- Round-trip browse filters, paging, supported prefixes and IDs. Exercise word, symbol, sign, query and frequency links, including Unicode at the length boundary, reserved characters, drilldown and return to the original page.
- Cover all six tools with and without Entry context. Check both valid handoffs and malformed, duplicate or misplaced Entry parameters.
- Pair accepted returns with rejected near matches for both adapters, including admin, recover, import list versus job, Entry detail versus delete, open redirects and injection. Check continuation separately from step-up.

Keep all existing HTTP and JavaScript-disabled Chromium integration suites green, including `test/login.test.js`, `test/local.test.js`, `test/browse.test.js`, `test/search.test.js`, `test/print.test.js` and `test/translate.test.js`. Follow real links and ordinary forms, check redirect locations and visible state, and retain JavaScript-enabled progressive workflow coverage. Verify protected returns through the existing writer, media, admin and web import suites.

### Out of Scope

Leave [Legacy Redirects](#legacy-redirects) for `signbank.org` unchanged. The separate `sp20` query-parameter patch follows Candidate 4. Leave Static Export publication, switching and reconciliation to Candidate 4. Preserve the URL scheme, authentication protocols, permissions, search semantics, FSW storage and rendering behavior.

### Further Notes

Candidate 3 follows [ADR 0002 on server-rendered workflows](adr/0002-web-ui-and-progressive-editors.md), [ADR 0003 on both authentication adapters](adr/0003-auth-oidc-and-local-adapter.md) and [ADR 0005 on FSW and localization](adr/0005-fsw-canonical-storage-and-i18n.md). Keep the existing search query interface available to the legacy bookmark handler. The [local tickets](../.scratch/signpuddle/issues/) introduce the contract through browse and sign-in, then extend it to search, tools and protected returns.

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

## Static Export Publication and Recovery Refactor

**Status:** ready-for-agent

### Problem Statement

Readers rely on stable download links while a Collection changes. A database commit can fail after a worker switches the live files. An operator needs to know which files are safe to restore and which discrepancies still block cutover. Today the worker, storage adapter and media workflows each know parts of the publication rules. If they disagree, recovery can discard a usable download or expose withdrawn content.

### Solution

Give one Static Export module responsibility for what constitutes a complete generation, when it can go live and how to withdraw or recover it. Operators can inspect a frozen installation without changing it, then run reconciliation separately to repair publication. Keep the existing [download formats and URLs](#exports).

### User Stories

1. As a reader, I want CSV and JSON built from the same Collection revision, so that I can compare the two formats.
2. As a SignMaker user, I want a dictionary feed for each dictionary, so that I can look up signs by term.
3. As a fingerspeller, I want an alphabet feed whenever a Collection has public mappings, so that I can use its preferred signs regardless of Collection kind.
4. As a reader, I want the previous download available during a rebuild, so that an unfinished file never interrupts my work.
5. As a manager, I want a superseded build to leave the live download alone, so that an older worker cannot replace newer work.
6. As an operator, I want to recover the last committed generation after a failed switch transaction, so that readers can download it while a refresh waits.
7. As an operator, I want cutover to report missing, stale, damaged or unexpected publications without changing them, so that I can inspect the original failure.
8. As an operator, I want reconciliation to distinguish a lost link from damaged bytes, so that I rebuild only when necessary.
9. As an administrator, I want restriction, archive and Entry deletion to withdraw public downloads before commit, so that old links cannot expose removed content.
10. As an editor, I want a rolled-back attachment change to restore eligible media and downloads together, so that readers retain access to the unchanged Entry.
11. As a private Collection member, I want downloads to remain behind authorization, so that recovery never publishes my Collection.

### Implementation Decisions

The Static Export module (`static-exports`) owns public generation, integrity checks, pointer conventions, publication, withdrawal, verification and reconciliation. Keep `DiskMedia` behind `MediaStorage` for storage operations, installation checks and exclusive access. The export worker retains the leased loop, heartbeat, progress, failure phase, retries and private download preparation and expiry. Media publication coordinates attachment changes with the module's withdrawal and restoration operations.

**Generation and publication**

- Build from one read-only, repeatable-read snapshot of a published, public, unarchived Collection at the requested revision. Always include `entries.csv` and `entries.json`. Include `dictionary.json` exactly for kind `dictionary` and independently include `alphabet.json` exactly when `public_alphabet` has a row for this Collection. Share these rules with cutover.
- Keep the v1 `manifest.json` with Collection ID, revision, timestamp and each data file's byte length and SHA-256 digest. Use one integrity check (`complete()`) for recovery and verification. Require a real directory containing only the manifest and the listed data files. All must be regular files. Match the manifest to PostgreSQL and check every data file's allowed name, size and digest. Propagate permission and storage faults so they cannot trigger destructive repair.
- Stage privately on the destination filesystem and verify written bytes before switching. Lock the Collection row before taking its storage lock. Recheck eligibility, revision, installation and current Worker Lease ownership before switching. Record success, generation and manifest in the transaction that performs the switch.
- Under `MEDIA_ROOT`, install the immutable generation at `exports/generations/<cid>/<generation>`. Atomically rename a temporary symlink over `exports/live/<cid>` with the exact relative target `../generations/<cid>/<generation>`. nginx serves only the live projection. Retain the previous generation through database commit. Before pruning after commit, reacquire the storage lock and confirm the pointer still selects this publication.

**Verification and recovery**

The queued revision can advance while the saved generation and manifest still describe the previous successful build. Use the following distinct operations.

| Operation | Contract |
| --- | --- |
| `verifyPublication` for `signpuddle-import --cutover` | With writers stopped, return `expected`, `verified` and `unexpected`. Count every eligible Collection as expected. Verify only a succeeded public job at the current revision with a matching v1 manifest, required files, exact live symlink and complete generation. Count extra live names as unexpected. Preserve the CLI's cutover gates. Never write to PostgreSQL or publication storage, repair, withdraw, prune or requeue. |
| `reconcileExports` for media reconciliation | Inspect database and disk inventory under the existing installation checks and per-Collection lock order. For an eligible Collection, restore the complete generation recorded in PostgreSQL and prune orphans. Preserve a pending refresh even when the saved generation is older. Never adopt an uncommitted switch. Withdraw damaged files, clear invalid publication metadata and requeue the damaged public export. Remove public files for missing, private, unpublished or archived Collections without queuing a public build. Preserve existing temporary file cleanup. |

**Withdrawal**

Coordinate [media and publication](#media-and-publication) under the same locks. Clear the public generation and manifest in the write transaction and remove public access before commit. Fail closed if withdrawal fails.

- For attachment replacement or removal, validate the pointer and retain the withdrawn generation until the transaction outcome is known. On rollback, reacquire the locks and restore only if the Collection is still public and active, the original attachment is eligible and PostgreSQL still selects that generation. Never overwrite a successor. On commit retire only the withdrawn generation.
- For restriction, archive or Entry deletion, remove the live pointer and the Collection's generations irreversibly. Recovery must respect the current policy and committed publication record.

### Testing Decisions

Use one focused contract suite, `test/static-exports.test.js`, with synthetic Collections, disposable PostgreSQL and a temporary `MEDIA_ROOT`. Exercise public operations and observe actual files, symlink targets, reports and durable rows. Avoid assertions about helper calls or SQL text.

- Cross dictionary and non-dictionary kinds with and without a public alphabet. Check exact file sets, manifest data and checksums. Observe a complete old generation during a rebuild and a complete replacement after the atomic switch.
- Force a deferred commit failure after switching. Verify the old generation survives and reconciliation restores it while the newer revision remains queued.
- Compare database rows, directory contents, link targets and file bytes before and after cutover on missing pointers, same-size corruption and unexpected live names. Then reconcile the same fixtures and verify restoration, withdrawal or requeue. Confirm hidden Collections stay withdrawn.
- Exercise reversible withdrawal through rollback, concurrent restriction, superseding publication and successful commit. Check irreversible withdrawal removes both live access and retained generations.

Keep all integration suites green, including the real worker and nginx checks in `test/exports.test.js`, CLI checks in `test/cutover.test.js` and media and rollback workflows in `test/media.test.js` and `test/write-auth.test.js`.

### Out of Scope

Leave [Collection Write Authorization](#collection-write-authorization-refactor), shared [Worker Lease](#background-worker-lease-management-refactor) logic and [Legacy Redirects](#legacy-redirects) unchanged. Preserve the database schema, interchange formats, private download policy and storage backend.

### Further Notes

Candidate 4 follows [ADR 0006 on media storage](adr/0006-entry-media-storage-adapter.md) and [ADR 0008 on asynchronous Static Exports](adr/0008-async-exports-and-activity-telemetry.md). The [local tickets](../.scratch/signpuddle/issues/) cover publication, operational recovery and coordinated withdrawal.

## Background Worker Lease Management Refactor

**Status:** ready-for-agent

### Problem Statement

An administrator needs to know whether a long import is still running, needs fresh authorization or has failed. A manager needs the same confidence in an export after a worker restart. The workers maintain separate lease rules and mix transaction start time with current database time. A late worker could misjudge a deadline, lose a valid pause after rollback or overwrite a newer attempt's result.

### Solution

Give each running attempt a Worker Lease. Both workers use the same PostgreSQL rules to claim work, report progress, renew ownership and recover abandoned jobs. Each worker keeps its own decisions about what to do with a result and what the user sees.

### User Stories

1. As a Collection administrator, I want validation to produce one preview, so that I can review the batch before approving it.
2. As an importer, I want row and field errors preserved, so that I can correct a rejected upload.
3. As an approver, I want a long application to retain its lease, so that the entire batch can finish once.
4. As an approver, I want a late authorization failure to pause the import after rollback, so that I can confirm again without duplicating Entries.
5. As a Collection administrator, I want an exhausted import to offer manual retry, so that I can recover after an outage.
6. As a reader, I want an interrupted Static Export rebuild to leave the last eligible generation available, so that I can still download it.
7. As a private Collection member, I want only the current worker to finish my authorized export, so that an older attempt cannot replace it.
8. As a manager, I want export failures to retain their phase and progress, so that I can tell where the work stopped.
9. As an operator, I want workers to skip locked jobs, so that other ready jobs can proceed.
10. As an operator, I want one worker to take over an expired lease, so that a crash does not strand work.
11. As an operator, I want a returning worker to leave its successor's job untouched, so that the reported result stays trustworthy.
12. As an operator, I want transient retries spaced and bounded, so that a persistent fault cannot cause a tight retry loop.

### Implementation Decisions

One shared Worker Lease module owns the following rules for both queues. Keep the existing tables and let each caller supply its queue restrictions and domain updates.

1. Use PostgreSQL `clock_timestamp()` throughout lease eligibility, deadlines, ownership checks and retry scheduling. A transaction that began before a deadline must see the time that has elapsed since it began.
2. Atomically claim at most one row in `available_at` order with `FOR UPDATE SKIP LOCKED`. A queued row is eligible when availability is due. A running row is eligible when its lease has expired. Return no work if none qualifies. Set `running`, issue a fresh UUID token with a 30-second deadline, increment attempts and reset progress.
3. Renew every 5 seconds, persisting current progress and extending the deadline to 30 seconds from database time. Stop the heartbeat on every exit. Support explicit renewal on the caller's transaction client and return the database deadline as `renewedUntil`.
4. Guard each renewal, progress update, completion, retry and failure write atomically by row ID, running state, matching token and a live deadline. Signal `LeaseLost` on lost ownership. Stop the stale attempt without recording a failure, clearing the lease or changing its successor's work. Clear the token and deadline when the owner releases the job.
5. After rollback, permit only the same running claim to record its error outcome while the later of the stored deadline and its last successful `renewedUntil` is still in the future. Rollback undoes the renewal in PostgreSQL. The retained deadline cannot authorize success, revive an expired claim after both deadlines or override a replacement token.
6. Allow three processing attempts per retry cycle. For transient failures schedule the next attempt after `attempts × 5 seconds` (5 seconds, then 10). On the third failure report exhaustion to the caller. If a worker dies on its third attempt, the next claim may record exhaustion only. Never run the work a fourth time.

| Caller | Responsibilities retained by the caller |
| --- | --- |
| Web import | Restrict `jobs` to `kind='import'`. Keep `validate` → `preview`, approved `apply` → `succeeded`, authorization pauses (`paused`), exhaustion (`retryable`), and `failed` with applicable `error_row` and `error_field`. Preserve `updated_at` and manual retry. After locking the job during application, stop the pool heartbeat and renew on the transaction client. Retain `renewedUntil` across rollback for the guarded error write. |
| Exports | Keep private `prepare` and public `publish` on `exports`. Clear previous `failure` on claim. Preserve `progress` and the `build` or `switch` failure phase on errors. Record `failed` on exhaustion, using `failure='lease'` for exhausted abandoned work. Preserve the existing checks for access, expiry, revision and visibility alongside lease ownership. |

### Testing Decisions

Add one contract suite, `test/worker-lease.test.js`, using synthetic rows and independent connections to disposable PostgreSQL. Exercise the shared operations and inspect returned deadlines, errors and durable state. Avoid assertions about SQL text or timer internals.

- Lock the earliest eligible row and claim the next without waiting. Exclude future work and live leases. Race two claimants after expiry and verify one new owner and one attempt increment.
- Observe the 5-second heartbeat advance progress and the 30-second deadline. Check renewal against database time in an older transaction. Verify `LeaseLost` on stale operations and unchanged successor state.
- Roll back an explicit renewal. Once the original deadline passes, verify the same token can record a pause within `renewedUntil`. Reject that write after takeover or once both deadlines pass.
- Measure retry availability against database time. Verify no early claim, both delays, third-failure exhaustion and recovery after a third-attempt crash without another execution.

Keep all existing integration suites green. Follow the real worker and persisted-state checks in `test/web-import.test.js`, `test/write-auth.test.js` and `test/exports.test.js`, including the optional long-import cases. Verify each worker's own outcomes through its entry point.

### Out of Scope

Leave [Collection Write Authorization](#collection-write-authorization-refactor), import approval and session policy unchanged (Candidate 1). Leave Static Export publication, switching and reconciliation unchanged (Candidate 4). No schema, queue infrastructure, download policy or Activity Telemetry changes.

### Further Notes

This refactor preserves [asynchronous web imports under ADR 0007](adr/0007-legacy-import-and-redirects.md) and [public Static Exports and authorized private downloads under ADR 0008](adr/0008-async-exports-and-activity-telemetry.md). The [local tickets](../.scratch/signpuddle/issues/) introduce the contract through imports and then reuse it for exports.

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
