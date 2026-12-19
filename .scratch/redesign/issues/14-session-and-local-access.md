# 14: Manage sessions and local access

**What to build:** Continue, confirm or end a session in Orbit and reach account tasks on the correct site.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** resolved

**User stories:** [Spec 2, 4, 39–40, 57](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 19 · In place C `7397214`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] Render signed-out, continuation, signed-in, fresh confirmation, errors and sign-out with localized forms. Link to the configured Login’s My account and Linked identities only where supported.
- [x] Keep ordinary, silent and step-up Localized Destinations distinct, preserving eligible tool sources, filters and explicit locale. Recheck access. Background work must not extend idle time.
- [x] Keep native max_age=900, rotated credentials, logout and Back-Channel Logout. Support the independent local adapter with local password confirmation and zero Login calls. Never fall back to it during an outage.

## Test requirements

Use Login, navigation and local HTTP tests for continuation, unsafe returns, CSRF, session expiry, logout, wrong issuer and reset or disable. Exercise both adapters and verify no automatic writes on return.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The session log reports Codex model `gpt-6.3-astra`. This run used `-p astra` as specified for security-sensitive session and local access management. The starting commit was `e763fdf9bc3992f64ba8be30663070f2a1a6ee64`.
- The first failing HTTP assertion in `test/login.test.js` found the missing My account link. The Nexus test checks both localized Login URLs and excludes browser-supplied values. Signed-out, custom provider and local sessions omit the links.
- `test/navigation.test.js` checks eligible returns by intent, including tools with an Entry and rejection of repeated or injected options. Login and local HTTP tests cover filtered and long Unicode returns, CSRF, issuer checks, single use, native 900-second confirmation, credential rotation, session expiry, logout and Back-Channel Logout. A failed silent return rejects ambiguous responses and a changed session. Both successful and denied continuation leave the idle deadline intact.
- `test/local.test.js` checks password correction, reset, disable, loss of access, and that a private Entry remains readable after password confirmation until explicit deletion. The offline browser checks detect external requests from either the browser or the server. An issuer outage keeps local sign-in disabled. `test/admin.test.js` checks fresh authority after Login and no automatic Collection creation. `test/writer.test.js` checks draft recovery when Login requires interaction.
- Chromium over isolated HTTPS and disposable PostgreSQL exercised English, pt-BR and RTL Arabic with JavaScript off and on at 390 × 844, 768 × 1024 and 1440 × 900. Assertions cover continuation, Back, touch, keyboard focus, readable password errors, blank password fields on retry, confirmation, sign-out and horizontal overflow. Visual checks covered the Arabic phone, Brazilian Portuguese tablet and English desktop layouts.
- Review of `c13e652` found a credential refresh on a rejected callback with a swapped session. A regression reproduced one unexpected refresh. The read-only session check in `5e6ff2b` leaves the other session's renewal credential untouched until its next valid request. A canceled step-up now has separate coverage for single use, localized feedback and unchanged confirmation.
- The review fixes also send `ui_locales` to Login at logout, preserve a valid decomposed Unicode username after a failed sign-in, and allow language changes during local password confirmation. The browser verifies that the switch retains the review destination and sends neither a password nor the pending action. Both adapters share viewport and touch target checks. All seven focused review tests passed.
- Both reviewers flagged the language of early form errors on recheck. Chromium reproduced an English error when the user selected Arabic after losing the session cookie. In `0dafb50` each language button submits the selected locale before CSRF validation. The regression now observes an Arabic 403.
- The first full run after those fixes exposed a shared client address in the local browser tests. The added confirmation requests caused a 429 in the later Unicode search test. Each browser now has its own synthetic address. The test asserts a 303 before checking the full search and frequency focus. All 23 local tests passed with the application throttle unchanged.
- Final `/code-review` through `b98c92a` found zero outstanding Standards or Spec findings. The final `npm run check:ticket -- e763fdf9bc3992f64ba8be30663070f2a1a6ee64` passed lint, typechecking and all 494 tests with zero failures, cancellations, skips or todos (exit 0).
