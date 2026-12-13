# 35: Validate protected return destinations for OIDC and local accounts

**What to build:** Return writers and administrators to the right page after sign-in, silent continuation or identity confirmation. Let them review the next action without replaying a write or accepting a forged destination.

**Blocked by:** [32: Preserve localized browse destinations through sign-in](32-preserve-localized-browse-destinations.md)

**Status:** resolved

**Spec:** [Browse Navigation and Return Destinations Refactor](../../../docs/spec.md#browse-navigation-and-return-destinations-refactor)

## Acceptance Criteria

- [x] Use the shared destination model for protected links, form actions and challenge returns across drafts, Entry writing and deletion, media, Collection administration, recovery and imports. Remove separate route patterns and suffix checks from both authentication adapters. Keep access checks in the workflows.
- [x] Allow ordinary sign-in to localized drafts, Entry creation, edit and delete, the imports list and an individual import. Keep Collection creation, admin, recover and the session endpoint out of ordinary sign-in returns.
- [x] For step-up allow only `/auth/session` or a query-free localized Collection creation, admin, recover, individual import job, Entry detail or Entry delete page. Require supported prefixes and valid resource UUIDs. Exclude the imports list, new and edit Entry forms, drafts, search and tools.
- [x] Keep OIDC session step-up fixed to the session page. Check server-selected workflow returns by intent at challenge and callback. Preserve the one-use transaction, session binding, issuer-error fallback and `max_age=900`. Never let posted input override the OIDC target.
- [x] Validate local step-up before prompting and again on password submission. Default a missing target to the session page. Reject ineligible or injected returns with 400 and no redirect. Preserve origin, CSRF, password and session checks.
- [x] Keep silent OIDC continuation distinct. Preserve the session page, filtered browse list, writer, administration, Entry media and import destinations. Append `continued=1` exactly once without losing filters or extending idle time. Preserve draft recovery, permission rechecks and explicit confirmation before any write.

## Verification notes

- [x] Extend `test/navigation.test.js` with paired allowed and denied examples by intent for both adapters. Include Collection new, admin and recover, import list versus job, Entry detail versus edit and delete, session fallback, missing prefixes, malformed IDs, extra segments, injected query or fragment, external URLs and continuation with existing filters.
- [x] Exercise real redirects and form submissions in `test/login.test.js`, `test/local.test.js`, `test/admin.test.js`, `test/writer.test.js`, `test/media.test.js` and `test/web-import.test.js`. Check the resumed page, rejected tampering, background activity and unchanged persisted data until an authorized submission. Keep all existing HTTP and JavaScript-disabled Chromium suites green.

## Verification evidence

- `test/navigation.test.js` pairs exact localized URLs and locale switches with ordinary sign-in and step-up eligibility. It checks silent continuation separately, including filters, and rejects malformed IDs, extra path segments, unsupported or missing prefixes, injected state, external URLs and media actions.
- `test/login.test.js` checks the fixed session target despite posted input, rejected and consumed altered transactions, session binding, `max_age=900` and the exact silent session redirect. `test/local.test.js` follows the drafts link, rejects ordinary admin returns on GET and POST, and checks local confirmation before and after entering a password, including the session default.
- `test/admin.test.js` follows recovery and administration challenges, checks that access and metadata stay unchanged on return, and verifies a filtered continuation with one marker and no idle extension.
- `test/writer.test.js` follows canonical drafts and Entry form sign-in links, checks denied edit and delete access, and verifies draft recovery, issuer-error fallback and explicit deletion without JavaScript.
- `test/media.test.js` follows silent authorization and step-up for attachment removal, checks background activity and confirms the file remains available until a new submission.
- `test/web-import.test.js` checks list and job sign-in links, rejects a malformed job link and checks that the resumed job still needs approval before Entries appear. `test/local.test.js` completes the password challenge and separate approval in Chromium with JavaScript disabled.

`npm run check:ticket -- f1e10b9` passed typechecking and all 375 standard tests with no skips. All three optional long import cases passed in the earlier extended run. That run identified two test isolation issues. The media test now checks its own session and the signed-out import link test uses a synthetic job ID independent of any prior session.

After review, `test/admin.test.js` exercises an interrupted recovery selection, checks the localized recovery page with one continuation marker and verifies that a revoked grant still blocks access. `test/login.test.js` verifies that rejection consumes the bound transaction before a replay. Browse and protected views now share the layout context and Entry links.

The final `npm run check:ticket -- f1e10b9` passed typechecking and all 376 standard tests with no skips.
