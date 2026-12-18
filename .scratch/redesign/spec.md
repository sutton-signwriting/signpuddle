# SignPuddle · Orbit redesign

Status: ready-for-agent

## Problem Statement

I can find a sign, open it and lose the page of results that made it useful. Reading a passage, switching languages or signing in to save it should leave me in the same place. As a writer, I need to tell a preview from a published change and recover work when someone else edits first. I may have proved ownership of my old SignPuddle accounts in Login and still be unable to edit my work. As a Collection administrator, I need to know exactly whose access will change and what they will retain.

## Solution

Carry Login’s Orbit design through SignPuddle. Start with a localized directory and put search, three reading layouts and personal lists together in each Collection. Open a Split Entry with a clean reading surface, real SignWriting, attribution and tools. Keep the selected Entry in view through Login and leave the final save to the reader.

Give writers one draft and review flow for current and imported work. Restore ownership and Collection Grants from verified Account Claims in the background. Let managers reassign work separately. Show administrators the effect of a proposed change in one Collection before they confirm. Preserve existing tools, data transfers and independent installations.

## User Stories

1. As a newcomer, I want to recognize SignWriting across Login and SignPuddle, so that I know where I am when I move between them.
2. As a multilingual reader, I want to switch interface languages without losing my destination, so that I can understand the controls around a sign.
3. As a keyboard or touch user, I want readable labels, focus and feedback across screen sizes, so that I can finish each task on my device.
4. As a visitor without JavaScript, I want ordinary links and forms, so that I can search, sign in and contribute even when enhancements fail.
5. As a visitor, I want flags, place links and country, region, language and kind filters, so that I can narrow a long directory.
6. As a reader, I want accurate counts, pagination and a way out of empty or invalid results, so that I can find an accessible Collection.
7. As a returning visitor, I want old bookmarks to open the right page or offer a safe way back, so that I can use links shared years ago.
8. As a reader, I want to switch Collections and choose signed and spoken languages separately, so that I can read signs with familiar terms.
9. As a contributor, I want relevant tools, downloads, writing and settings actions near the Collection title, so that I can start an allowed task.
10. As a reader, I want Cards, Reader and Columns, so that I can scan, compare or read vertically without resetting my search.
11. As a phone reader, I want a preview that opens separately and returns to my selection, so that I have room to read.
12. As a reader, I want to filter by topic and change sort order, so that I can explore related Entries predictably.
13. As a visitor, I want to bookmark and remove Entries for this visit under Saved, so that I can come back without an account.
14. As a signed-in reader, I want to save or remove Entries in my account, so that I can return on another device.
15. As a writer, I want Mine to follow current ownership, so that I can find the Entries I look after.
16. As a reader, I want Word, Symbol, Sign and Query controls above results, so that I can refine a search in place.
17. As a reader, I want exact, prefix and contains matches for a word or phrase, so that I can use part of a remembered term.
18. As a researcher, I want to select a symbol base, fill, rotation and part, so that I can distinguish variants and sequence use.
19. As a signer, I want to paste or build a sign and control structural matching, so that I can find related signs.
20. As a researcher, I want to submit a complete FSW query, so that I can match ranges, order and positions within a sign.
21. As a reader, I want correction hints for errors and different choices after zero matches, so that I know what to try next.
22. As a researcher, I want occurrence and Entry counts and reversible frequency drilldown, so that I can explore the whole result set.
23. As a reader, I want to jump to a matched sign or passage position, so that I can see the match in context.
24. As a reader, I want browser Back and Back to results to restore my options, layout and page, so that I can continue comparing matches.
25. As a reader, I want signs and vertical passages beside their terms and description, so that I can read both comfortably.
26. As a reader, I want languages, notes, sources, original credit, dates and revision history, so that I can understand an Entry’s provenance.
27. As a reader, I want to view images, play videos and share a clean Entry link, so that others can consult the same material.
28. As a reader, I want to preview and copy my chosen FSW or SWU notation, so that I can reuse the correct encoding.
29. As a reader, I want separate line, fill and background colors with matching and transparency, so that a sign fits my material.
30. As a reader, I want scaled, padded SVG and PNG downloads and printed output matching my preview, so that I can rely on the result.
31. As a passage reader, I want to adjust column dimensions and spacing and preview page breaks, so that I can print without losing signs.
32. As a visitor, I want Login to identify the selected Entry and task, so that I can sign in on the right site.
33. As a reader, I want to resume after consent or sign-in in the same tab or a separate window, so that I keep my position.
34. As a visitor, I want cancellation to preserve my place and visit bookmarks, so that I can keep reading privately.
35. As a new member, I want to verify my email and optionally link historical accounts in Login, so that I can return without completing a profile.
36. As a returning reader, I want to recover my password through Login, so that I can resume a valid task after signing in again.
37. As a reader, I want to confirm Save to account on the selected Entry, so that signing in alone saves nothing.
38. As a reader whose pending action expired, I want to stay signed in and start again, so that I can finish safely.
39. As a member, I want session continuation, recent sign-in, account links and sign-out, so that I can manage access and return to work.
40. As an independent user, I want local sign-in and password confirmation, so that I can use SignPuddle without Login.
41. As a contributor, I want to start an Entry with terms, a sign or passage and descriptive fields, so that I can publish a complete record.
42. As an editor, I want to revise someone else’s Entry with credit for my edit, so that the original author remains visible.
43. As a writer, I want to preview, correct, cancel or publish from one form, so that I control what readers see.
44. As a writer, I want manual draft saves and visible autosave results, so that I know which changes are safe.
45. As a writer, I want to resume or explicitly discard work in My drafts, so that I can manage unfinished Entries.
46. As an interrupted writer, I want my late submission kept privately across renewed authentication, so that only I can recover it.
47. As a writer using two tabs, I want a choice between competing draft copies, so that the newer one survives a stale submission.
48. As a writer, I want to compare a newer publication with my draft and review my choices, so that I never overwrite someone’s changes silently.
49. As a signer, I want to open SignMaker from each supported task and accept or cancel, so that I change only the field I chose.
50. As a passage writer, I want to accept or discard a whole SignText edit after nested sign changes, so that I decide what returns to my draft.
51. As a translator, I want dictionary choices, source links and optional alphabet fallback, so that I can resolve words and phrases.
52. As a fingerspeller, I want ordered alternatives and unmapped characters identified, so that I can correct a spelling.
53. As a contributor, I want to send a complete result to SignText or append to a new Entry, so that existing draft work survives without publishing.
54. As a creator, I want to attach initial media and correct bad uploads, so that readers can consult an illustration or recording.
55. As an editor, I want to replace or confirm removal of an attachment, so that obsolete media stops being served.
56. As a manager, I want to confirm deletion against the latest Entry after recent sign-in, so that I cannot delete an unseen revision.
57. As a returning author, I want Login to handle all linking, so that imported Entries have the same controls as other Entries.
58. As an Entry Owner with View, I want to edit my own work, so that limited Collection access still lets me maintain it.
59. As a claimant, I want only Entries still owned by my historical names transferred once, so that existing reassignments stand.
60. As a claimant with several names, I want my highest historical permission per Collection, so that claim order makes no difference.
61. As a claimant, I want a later qualifying claim to restore revoked access, so that each new proof takes effect.
62. As an administrator, I want retries to respect later revocations, so that delivery failures never reverse my decisions.
63. As an operator, I want authenticated delivery and reconciliation before or after import, so that interrupted restoration converges safely.
64. As a manager, I want to reassign one Entry or a contributor’s work in my Collection, so that responsibility can change without altering account ownership.
65. As a Collection administrator, I want to find a member or add a person by name or Community Handle, so that I can select the right Global Account.
66. As an administrator, I want to see Site Grants separately and follow a link to Login, so that I know where to change broader privileges.
67. As an administrator, I want to compare current and proposed access before granting, changing or revoking it, so that only my intended change takes effect.
68. As a member, I want a review to explain retained public, author and private access, so that I understand the consequences of revocation.
69. As an administrator, I want protection from self-changes and removal of the last administrator, so that someone can still manage the Collection.
70. As an administrator, I want to review again after a concurrent change or fresh sign-in, so that I confirm current information.
71. As a member, I want administrators who lose authority to lose access to the member list, so that membership stays private.
72. As a global administrator or local operator, I want to create a Collection or recover administration explicitly, so that I can help without automatic private access.
73. As a manager, I want to maintain descriptive details, so that readers find the right Collection.
74. As an administrator, I want to review geographic and access defaults and confirm archive, so that exposure changes deliberately.
75. As an administrator, I want to maintain ordered alphabet mappings, so that spelling tools use the intended signs.
76. As an importer, I want a private upload receipt, sample, errors and counts, so that I can check creates or updates before approval.
77. As an approver, I want progress, pauses, retry and a completion receipt, so that I know which batch actually applied.
78. As a reader, I want the latest available Static Export, manifest and eligible feeds, so that I can reuse a public Collection.
79. As a manager, I want to check and refresh a public build, so that I can recover from failure.
80. As a private member, I want an authorized download with status and retry, so that my Collection stays private throughout preparation and retrieval.

## Implementation Decisions

### Orbit across the site · Wayfinder 01, 17, 18

- Keep the existing Express, Nunjucks and PostgreSQL application. Use Orbit’s mark, violet geometric surround, white rounded panels, Manrope type, restrained outlines and prominent violet actions. Use the Collection header for navigation, title, language, kind, counts and contextual actions. Keep decorative geometry outside sign surfaces. Self-host licensed assets. Exclude demo roles, example accounts, device selectors and comparison bars.
- Start with real links and server-rendered forms. Preserve safe values, chosen action, accessible names, logical focus, keyboard escape and return, visible status, contrast and touch targets. Stack panes or open a separate detail view on phones. Keep the document usable during asset, script, render or service failure. Use UI Catalog messages, explicit BCP 47 locale first, then account, browser and English for unprefixed visits. Fall back by message through base language to English. Mirror the interface for Arabic while retaining notation direction and passage order.
- Show authorized directory filters, flags with country names, places, icons, descriptions, kind including Encyclopedia, counts and pages. Provide clear filters and localized recovery on empty, invalid, unavailable and missing pages. Preserve Legacy Redirect resolution for all five prefix families, locale and numeric identifiers, search and tool destinations, eligible feeds and the configured temporary or permanent status. Keep missing, ambiguous and hidden targets indistinguishable.
- Use the current Localized Destination rules for navigation, language switches and authentication. Extend the typed state with only validated options belonging to this screen. Reject unsafe paths, unsupported combinations, extra or repeated singleton parameters, arbitrary nested destinations and protocol endpoints. Encode once per boundary. Preserve bounded full-length Unicode searches. Store long return context locally under an opaque, browser-bound reference when necessary. Keep posted bodies, drafts and credentials out of links. Reauthorize every destination.
- Keep ordinary sign-in, silent continuation and step-up eligibility distinct. Initial sign-in may resume browsing, searches, supported tools with an Entry, drafts, writing, deletion and imports. Keep Collection creation, administration and recovery on protected returns. Step-up uses server-selected review destinations only. Silent returns are background activity. Never repeat a mutation from a callback.

### Collection reading and search · Wayfinder 18, 20, 24

- Choose a readable Collection by kind and signed language, including Dictionary and Literature. Offer spoken-language terms independently of the signed language and interface. Preserve ordered originals and show missing translations honestly. Expose six tools, available downloads and permitted contributor actions. Keep visitors free of writing and administration controls.
- Support Cards with sign previews, Reader with selection beside the list on wide screens and separate on phones, and a compact Columns view. Open the full Split Entry from each. Use real ISWA glyphs. Preserve active search, filters, sort, page and selection across layout changes. Apply topic, All, Saved or Mine and term ordering to the authorized set before counting or paging. Never expose a hidden, archived or deleted item through counts, choices, saved items or previews.
- Keep visit bookmarks separate from durable, unique account saves. Allow removal from each list. Bind visitor changes to this browser and account changes to the live principal. No silent migration on sign-in. A signed-in reader may save directly. Mine follows current ownership independently of attribution or editing others’ work.
- Render Inline A above the results with bookmarkable GET forms. Keep mode-specific options, accessible examples and matching terms or positions. Word uses literal normalized, case-folded exact, prefix or contains matches with existing ranking. Symbol takes an ISWA base, optional fill and rotation and any, spatial or sequence part. Sign uses canonical equality or structural matching with sequence, variants and locations. Query accepts bounded complete FSW queries, including ranges, wildcards, temporal order and variance within individual signs. Preserve indexed candidate checks, deterministic ties, time and complexity limits.
- Keep invalid input beside a correction hint. Explain excessive searches without partial results. For valid empty results offer **Edit search** and **Browse all entries**. Count repeated occurrences and distinct Entries across the full filtered set, separating spatial and sequence parts. Support group, base and symbol views, drill through group, base, fill and rotation, page hits, remove constraints, clear and return to the original results page.
- A hit opens the matching field and position. Preserve criteria, filters, language choices, sort, layout, frequency focus, both page numbers, selection and reading anchor for **Back to results**, browser Back and return through Login. Reconstruct validated anchors locally. Keep standalone Entry links canonical and free of private or search state.

### Split Entry and tools · Wayfinder 17, 20, 23

- Put the sign or passage on plain white beside terms, description and author, stacked on phones. Omit decoration and the redundant SignWriting label there. Support either field or both regardless of kind. Read passages down then right. Include language labels, topic when known, source, notes, dates, media, sharing, enlargement, SVG and PNG. Preserve original credit separately from editable text, current owner and editor. Record revision, time, changed content categories and safe editor credit atomically. Show known history only and keep internal identifiers, private evidence and audit data out of public views.
- Notation starts in FSW. Convert explicitly to or from SWU for preview and copy, including selectable text without clipboard access. Validate whole input, inventory, coordinates, sequence, lanes, punctuation and work bounds. Persist and index only canonical FSW. Explain invalid, mixed or unavailable renderings with a text fallback. Previews never edit Entries.
- Fully redesign **Customize**. Keep scale, padding, bounded rendering and print. Use independent Line color, Fill color and Background color. Match background follows the background, including Transparent. With matching off, retain the chosen fill. Clear underlying strokes where transparent matching fills overlap symbols. Show a checkerboard only in the preview. Preserve actual color and alpha in both SVG and PNG.
- Fully redesign **ColumnMaker** controls and preview while preserving pagination, lane shifts, punctuation, scaling, overflow warnings, page breaks and print order. Keep width, height and spacing limits. Both display tools accept standalone FSW, read-only Entry content or private preview input from the relevant editor. Recheck access on every read, print and download.
- Redesign the surrounding pages and handoffs for **SignMaker** and **SignText**. Preserve both workspaces. Support blank and seeded forms, plain FSW correction, preview and onward actions. Keep SignMaker’s optional dictionary and alphabet feeds, writer, Entry, sign search and nested SignText launches. Accept validates into the invoking field only. Cancel leaves it intact. Support nested cancel, sign reuse, order, lanes, punctuation and removal. Accepting one sign does not commit the passage. Preserve unsent work if loading fails.
- **Translate** matches longest dictionary phrases first with optional alphabet fallback. **Fingerspeller** requires a readable alphabet. Show ordered alternatives, source Entries, spacing, unresolved words and missing characters. Recheck sources and choices. Only a complete result can open SignText or, with Add, append privately to a new Entry form. Preserve existing draft text without automatic save or publication.

### Partner sign-in and return · Wayfinder 19, Login 29–32

- Trust fixed HTTPS registrations only. Staging pairs test.signpuddle.org with login-test.signwriting.org. Login accepts Entry context for test.signpuddle.org, signpuddle.org and www.signpuddle.org. **Claim delivery in production specifically requires www.signpuddle.org paired with login.signwriting.org.** The existing production preset uses signpuddle.org. Add an explicit www pairing for the paired deployment, keeping apex bookmarks usable. Do not treat the hosts as interchangeable in cookies, Site Grants, callbacks or audiences. Use the configured client ID, exact site, same-origin registered `/auth/callback` and `/signed-out`, and separate secrets, databases and keys per environment. Preserve staging gates, noindex, loopback logout and same-issuer transport restrictions.
- Use the configured issuer’s discovery document with exact issuer and trusted endpoint origins. For an Entry push the code request to the discovered `pushed_authorization_request_endpoint` with `client_secret_basic`. Add only `signpuddle=read:N` or `signpuddle=save:N` as task context. N is a positive decimal Entry number of 1–16 digits without leading zeros. Keep UUIDs, Collection, text, search, return path, position, bookmarks, unsaved input and actual operation in SignPuddle. Login renders the registered site and localized action. Use the returned authorization URL with client ID and request URI once. Fail closed if the push fails.
- Include registered redirect URI, `response_type=code`, `openid profile`, `ui_locales`, random state and nonce and S256 PKCE. Request `remember_session` for eligible device choice and respect only the granted scope. Request `offline_access` and `prompt=consent` only for approved initial renewal. Preserve non-Entry sign-in, `prompt=none` continuation and native `max_age=900` step-up. Bind verifier, nonce, state, issuer, client, callback, intent, selected Entry, initiating browser and session including absence to a single-use server transaction.
- In place C uses an isolated, opener-free top-level Login window over the reader. Keep a way to continue in this tab or keep reading. Use ordinary same-tab navigation without JavaScript or if opening fails. Never frame Login or collect its credentials. The SignPuddle callback can send only a completion signal on a random per-attempt same-origin BroadcastChannel. The reader reloads its own session and validated destination. A message confers no authority.
- Consume once and validate the browser, unchanged initiating session, state and response issuer even on `access_denied`. Valid cancellation at sign-in or consent returns a visitor to the same Entry with visit bookmarks intact. Reject substitutions, replay, ambiguous responses or expired authorization without a new session. Exchange a valid code using the original verifier, callback and `client_secret_basic`. Verify RS256 against discovered JWKS, issuer, audience, authorized party, timestamps, nonce, bindings, authentication time, session ID and UUID subject. Require subject-matched UserInfo. Rotate the opaque browser handle. Keep tokens server-side. Preserve original session limits, encrypted serialized rotation, logout invalidation and same-account challenges.
- Preserve context through existing-session consent, six-digit registration verification, optional linking or **Skip for now**, no-match continuation and password recovery followed by fresh sign-in. Login owns those interactions and skips optional profile setup on partner return. Neither a password reset nor a claim establishes a partner session. Keep session controls, configured links to Login’s My account and Linked identities, sign-out and local-mode password confirmation separate.
- Attach the pending save to the returning session and Entry atomically. On return offer **Save to account** separately from authentication. Check live session, principal, Entry access, expiry and single-use confirmation again at commit. A valid authentication with an expired action leaves the reader signed in on the Entry with an explanation that nothing was saved. **Start again** issues a fresh confirmation only. Refuse stale actions after switching accounts, losing access or signing out.

### Writing and authority · Wayfinder 08, 17, 20, 22

- Reuse the writer for new and existing Entries, including imported ones. Preserve terms with escaping and language tags, sign, passage, notes, description, source and attribution. Require a valid sign or passage to publish. Keep raw unfinished input private. Preview, correct, save manually, cancel or publish explicitly. Preserve visible autosave states, My drafts, resume and confirmed discard. Autosave cannot advance idle time or race the selected submit action.
- Save before a challenge. Keep bounded late submissions under a single-use form binding for the original writer and target. Never reveal work to a different issuer or subject. Offer restore or discard of a competing copy. Compare changed published and draft values including notes, let the writer choose what to keep and review the revised draft before a separate publication. Compare draft, base and current revisions again. Preserve work on failure without disclosing newly restricted content.
- Keep attribution, draft ownership, creator and current Entry Owner distinct. Set ownership on interactive creation. Owners with at least View can edit their own terms, metadata and SignWriting through ordinary controls and draft recovery. Editors can edit others. Enforce required fresh Edit Site Grants where configured. Ownership grants no general Add, Edit, media, management or private visibility. Recheck ownership under lock after waiting. Keep the original author visible, credit edits and consume only the published draft revision with content, terms, projections, history, audit and existing eligible Activity Telemetry effects.
- Use Collection Write Authorization on existing Collection changes by people and jobs. Fetch required external authority before resource locks. Use the caller’s transaction connection, lock Collection, reload permission, check policy, stored geography, exact required Site Grant and pinned revisions, then lock target before draft or job. Recheck session and recent authentication after waits before mutation or withdrawal. Keep the signed claim consumer on its own restricted service authority with the same local serialization and atomicity. Keep 404 for absent or hidden targets, 403 for visible forbidden actions and 409 for drift. Retain origin and CSRF checks on browser mutations, private no-store responses, rate and size limits, localized 422 and 413 errors, safe 503 retries and 303 redirects after successful form changes.
- Preserve creator Add eligibility for initial media at revision one, otherwise require Edit. Validate type, size and bytes, stage privately, reauthorize completion, allow replacement and confirm privileged removal. Preserve authorized image and video access, seeking and public withdrawal. Managers confirm deletion explicitly after recent sign-in. A newer revision returns them to the current Entry. Never withdraw bytes on a rejected change. Keep tombstones out of search, links, saved results and new exports.

### Verified Account Claims · Wayfinder 06, 08, 22, Login 33–34

- Login owns proof, registration, Linked identities, assistance, disputes and username reservations. Keep linking actions, prompts and banners off Entries. Do not infer ownership from UserInfo, profile, Community Handle, attribution, email or a browser submission. Replace the earlier synthetic pull proposal and `sp20-claim+jwt` fixture with Login’s implemented push contract.
- Accept a compact JWT in the raw body of HTTPS `POST /account-claims` with `Content-Type: application/jwt` on the paired origin only. No locale prefix, redirect or browser challenge. Admit this specific service request through the staging gate while protecting browser routes. Isolate the receiver’s database privileges from web, importer and local accounts. Verify before looking up even an accepted reference. Use only the configured issuer’s discovered JWKS, supporting rotation by `kid`. Require RS256 and `typ=account-claim+jwt`.

| Environment | Exact issuer | Exact delivery endpoint and audience |
| --- | --- | --- |
| Staging | `https://login-test.signwriting.org` | `https://test.signpuddle.org/account-claims` |
| Production | `https://login.signwriting.org` | `https://www.signpuddle.org/account-claims` |

- The complete payload is `iss`, `aud`, `client_id`, `sub`, `source`, `legacy_username`, `claim_id`, `iat` and `exp`. Require the exact paired issuer, single string audience equal to the absolute HTTPS endpoint including path, registered client ID, UUID Global Account subject, source `sp20`, nonempty exact username and stable UUID claim reference. Preserve case, spaces and Unicode without normalization. Reject NUL and unpaired surrogates. Require integer Unix seconds with `iat ≤ now < exp` and `exp = iat + 60`. No email, passwords, proof evidence or grants. Exclude tokens, names, bodies, receipts, secrets and bind parameters from logs.
- Serialize contenders. In one local transaction resolve the principal by exact issuer and subject, bind issuer and claim ID immutably to subject, source and name, enforce uniqueness by issuer, source and exact name, apply all eligible effects and audit them. A conflicting binding fails with 409. A valid repeat, even freshly signed, acknowledges without reapplying any effect. Invalid proof, wrong pair, outage or rollback gets no success receipt.
- **Only after commit**, return HTTP 204 with `SignPuddle-Claim-Receipt` equal to unpadded base64url of HMAC-SHA256 keyed by the UTF-8 confidential client secret over ASCII `account-claim-accepted:` immediately followed by the exact compact JWT bytes. Compute it for the received token even on a repeat. Login times out after five seconds, follows no redirects and retries missing or invalid acknowledgements after its one-minute lease with fresh proof and the same claim ID.
- Keep trusted historical ownership evidence separately from editable attribution during offline import. Transfer each still-owned Entry once, including when names overlap. Never reclaim a reassigned Entry or change original credit. Quarantine ambiguous evidence. Managers and administrators may separately review and reassign one or all of a historical or current contributor’s Entries within their authorized Collection. Require recent sign-in, reviewed membership of the set, current authority and explicit confirmation. Audit changes. Preserve Legacy Identities, usernames and grants.
- For each **distinct qualifying claim**, consider only Collections covered by that newly claimed name’s verified historical grants. Within each, take the highest valid historical level across all names claimed by that principal, including already bound rows, Manage and Admin. Restore it automatically even after a prior revocation or downgrade. Keep stronger current access. This supersedes the synthetic consumer’s local-override veto. Leave unrelated Collections, defaults and Site Grants untouched. Verify import checkpoints and serialize policy changes with administrator writes. Inactive Collections stay hidden.
- Support import before or after proof. Persist accepted bindings even with no matching imported data. Reconcile newly eligible, unprocessed evidence locally after publication, resume and interrupted work. Mark each applied effect durably with its audit and revision. Replaying a delivery, import or reconciliation cannot undo a later revocation or reassignment. Login alone queues missing deliveries through its paired operator reconciliation and tracks pending versus acknowledged in Linked identities. Preserve its leases, references and receipts. Enable `receiveClaims` on exactly one paired Login registration only after receiver readiness. Local mode never binds claims.

### Access and data transfer · Wayfinder 17, 21

- Use Split A. Show the member list beside one person’s access or a separate detail on narrow screens. Support name and Community Handle search, **Add person**, disambiguation, empty results and safe return. Show authorized Site Grants read-only and link to the paired Login’s localized Site privileges page. Login’s current UserInfo exposes the authenticated subject’s locale and site-filtered grants only. It supplies no partner directory or third-party grant lookup. Keep those capabilities behind a separate approved Login integration. Never scrape its admin pages, query its database, substitute the actor’s grants or treat missing data as no grants.
- Compare one existing and proposed Collection Grant, effective access after defaults, remaining owner rights and unchanged scopes. Grant, change or revoke View, Add, Edit, Manage or Admin. Cancel without writing. Require recent Admin confirmation for the same named Collection and person. Reject self-changes server-side, even with multiple admins. The last administrator can appoint another, who can then change the original administrator’s grant. Prevent removing the last enabled administrator. Keep explicit recovery separate.
- Pin the reviewed policy and target. A concurrent change requires fresh review of the latest permission. After reauthentication return to review and require confirmation again. If authority disappears hide the list and pending details. A private Collection requires an explicit grant even for geographic administrators. Revoking it removes access. Public View, registered defaults and qualified owner editing survive where applicable.
- Keep audited creation and explicit recovery by ID for a fresh global administrator or local operator. Recovery self-grants Admin without revealing private content beforehand or unarchiving. Managers maintain descriptive metadata and refresh public builds. Admins control country and matching region, public and registered defaults, visibility, ordered alphabet mappings, imports and archive. Preserve withdrawal before restriction, archive or deletion and safe rollback.
- Preserve private asynchronous CSV and JSON create or update imports with explicit FSW or SWU, validation, sample, counts, row and field errors, digest and revision checks, explicit approval, progress, pause, retry and completion. Never accept owner claims from interchange. Keep Worker Lease fencing and all-or-nothing application. Public downloads show available Static Export versions, manifest, checksums, eligible SignMaker feeds and unavailable states. Keep the previous eligible generation during rebuild. Recheck private CSV and JSON access on preparation, status and retrieval including expiry, failure and retry.

## Testing Decisions

Start each implementation ticket with a failing observable assertion. Use synthetic data and services only, disposable PostgreSQL, production-like restricted roles, local HTTPS and temporary storage. Assert the response, subsequent authorized reads and durable effects. Check denied requests for both disclosure and unintended changes. Avoid tests of markup structure, private helpers or prototype internals.

- Follow the browse, navigation, search, writer and admin suites through HTTP and ordinary forms. Compare indexed results with a reference scan and use worked rendering, alpha and pagination examples from print tests. Include revoked access, concurrent sessions and held locks as in Collection Write Authorization tests.
- Extend the Login fixture for pushed requests, cancellation, session swaps, independent clocks and captured synthetic onboarding and recovery. Exercise both origins. Independently sign delivery requests and compute expected receipts against SignPuddle’s real HTTP receiver. Include malformed and stale repeats, rotating keys, conflicting names, outage, restart, lost acknowledgement, rollback and revocation. Login’s synthetic partner alone cannot prove local effects.
- Follow snapshot, legacy claim, web import, export, media, activity and Worker Lease tests through CLI and worker entry points. Observe actual files, policy changes, receipts and retry outcomes with separate connections. Verify nginx, gated staging and independent local mode without contacting live services.
- For every UI ticket use localized Playwright Chromium with JavaScript off and on following Translate and print workflows. Compare phone 390 × 844, tablet 768 × 1024 and desktop 1440 × 900 against the relevant approved design. Include English, Brazilian Portuguese with fallback and right-to-left Arabic, long labels, touch, keyboard, focus, errors, Back and overflow. Confirm equivalent outcomes for ordinary forms and enhancements.
- Record the starting commit, stage the entire implementation ticket and run the repository’s ticket check against that base. Run suites serially. Map each behavior to automated evidence and record remaining deployment checks separately.

## Out of Scope

- Login account management, proof or dispute decisions, Site Grant writes, account synchronization, any change in another repository and the rejected Entry linking variants.
- Redesign of SignMaker and SignText workspaces, changes to ColumnMaker pagination, removal of existing features, new map or directory services, SignMail, server PDF, SPML writes and legacy rebuilds.
- Real records or backups, live imports, actual registration or proxy changes on servers, deployment, cutover and permanent redirect promotion.

## Further Notes

### Defaults where the reviews leave details open

- Apply the same Orbit shell and current behavior to gaps identified by Wayfinder 17. Start in Cards with Featured using existing browse order or search rank and stable ID ties. Offer A–Z and Z–A on the selected term. Use one optional writer-maintained topic per Entry, initially empty. Derive available spoken languages from term tags, prefer the UI language when available and otherwise retain original order. Reset page on a new filter, preserve it on layout switches. Restore a semantic reading anchor without scripts and precise scroll and focus when possible.
- Keep visit bookmarks under an opaque browser-session handle, account saves by principal and Entry. Use Login’s synthetic partner’s five-minute action window independently of ten-minute authorization. Assign a stable unique positive decimal display number to every Entry, including existing UUID records. Keep canonical UUID links and Collection-scoped legacy numbers unchanged.
- Use trusted snapshot owner references from the original historical username when unambiguous, with explicit provenance. Leave unknown owners unset. Keep the creator as initial owner of ordinary new work. Show a neutral localized editor label when no safe public credit exists. Retain stronger existing grants and limit each bulk reassignment to one Collection.
- Preserve the current apex deployment until a coordinated www registration and ingress change. Plan for safe apex reading links to reach the paired origin without forwarding authentication or service requests. Keep claim reception disabled on unpaired origins. Use verified same-issuer accounts already known to SignPuddle as the permission fallback with exact account identifier lookup. Mark remote information unavailable until Login provides authorized lookup. Full name, handle and other-person Site Grant support remains an explicit integration dependency.

### Review references

SignPuddle baseline `a09b7df`, Wayfinder map `77355df` and implemented Login `f5f5fac` including tickets 29–34. The resolved answers govern scope. Login’s implemented contracts supersede earlier transport proposals. Retain ADRs 0001–0008 and the existing isolation, authorization, localization, media, import and publication boundaries.

| Wayfinder | Reference |
| --- | --- |
| 01, 17 | Orbit C `13509bc` and the SignPuddle coverage inventory |
| 18, 19 | Collection switcher `37a27c8` and In place C `7397214` |
| 20, 23 | Revised Split Entry `3f5d433` and editor scope |
| 21 | Split A permissions `1838f40` |
| 06, 08, 22 | Reassignment and restored rights. Exclude the linking experiment `8779aba`. |
| 24 | Inline A `26a6da2` |
