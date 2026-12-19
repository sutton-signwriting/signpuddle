# 21: Return after signup or recovery

**What to build:** Keep a valid Entry task through first registration or forgotten-password recovery without exposing another writer’s work.

**Blocked by:** [20: Open Login in place over the reader](20-in-place-window.md)

**Status:** resolved

**User stories:** [Spec 35–38, 46, 57](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 19 · In place C `7397214`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [x] Exercise the same bound return through Login’s six-digit verification, no match, optional linking, partial selection or Skip for now, bypassing profile setup. Keep these prompts entirely on Login.
- [x] Resume password recovery only through a valid interaction, renewed sign-in and consent. Never open a session from email proof, reset or an Account Claim. Retain standalone recovery when a partner interaction lapses.
- [x] Restore the same task with separate confirmation or restart. Reject changed partner sessions and stale actions. Keep original drafts private, including after another account signs in.

## Test requirements

Model Login 31–32 at the synthetic issuer with captured mail and controlled time. Follow redirect and window branches, cancellation, reset replacement and session swap. Check returning subject, position, draft isolation and explicit save counts.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for security-sensitive onboarding and recovery returns and account isolation. The starting commit was `678be32cb350401a1dc4b965c19942c50f463d66`.
- The first Chromium test failed at **Create account**. The synthetic HTTPS issuer in `support/login-interactions.js` now models Login 31–32 with captured mail and a controlled clock. SignPuddle uses its existing pushed request, callback and save confirmation. No production routes or Login code changed.
- In `test/entry-login.test.js`, registration rejects an incorrect code before showing historical names. The six-digit code from captured mail leads to consent directly, through partial linking or through **Skip for now**. Tests check the linked and deferred names, the returning subject and cancellation on a matched SignWriting position with the visit bookmark intact.
- Recovery checks neutral acknowledgement, replacement and reuse of links, a different account, an old password, renewed sign-in and separate consent. Cancellation, loss of the interaction cookie and the ten-minute deadline leave only standalone reset. The mail link expires after thirty minutes.
- Chromium exercises ordinary redirects and the isolated Login window in English, Brazilian Portuguese and RTL Arabic. At 390 × 844, 768 × 1024 and 1440 × 900 it checks keyboard focus and readable feedback. The localized Entry, search and layout survive. Authentication and restart save nothing. A keyboard confirmation saves exactly the selected Entry for the verified subject.
- A changed partner session rejects approval and cancellation with HTTP 403. A different account sees neither the saved draft nor the late submission. After recovery the original writer can resume both, and the previous account’s open confirmation receives HTTP 403 without saving.
- Two initial session reads used Playwright’s request client, which bypasses Chromium’s local hostname mapping. Both returned HTTP 401. The committed checks use mapped Chromium tabs for all browser reads, including the authenticated account identifier.
- Standards review in `5e4df9d` added assertions for HTTP 401 and an unchanged Entry set after a late Publish, used a recovery subject distinct from the issuer default and centralized the mail recipient check. Spec review added expiry during reset submission with a private, reusable standalone retry and rejection after a second account signs in to Login. Re-review found no remaining issues on either axis.
- The first full run passed 566 of 567 tests. Chromium reported `ERR_NETWORK_CHANGED` on the initial loopback navigation in Translate, before sign-in. All 20 Translate tests passed in isolation (exit 0). No Translate code changed.
- The final `npm run check:ticket -- 678be32cb350401a1dc4b965c19942c50f463d66` passed lint, typechecking, build and all 567 serial tests, including 45 Entry Login tests. Zero failures, cancellations, skips or todos (exit 0). `git diff --check` passed.
