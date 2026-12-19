# 20: Open Login in place over the reader

**What to build:** Keep the Entry in view while Login handles credentials in a separate window.

**Blocked by:** [19: Confirm or restart a returned save](19-confirm-return-save.md)

**Status:** resolved

**User stories:** [Spec 32–34, 37–38](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 19 · In place C `7397214`

## Acceptance criteria

- [x] Open an isolated top-level Login window with no opener, accessible waiting state, Keep reading and Use this tab. Never frame Login. Follow the ordinary link when scripts, channels or popup creation fail.
- [x] Use a random per-attempt same-origin BroadcastChannel. Send only a completion notification from the partner callback. Reload current session and task before showing an outcome. Never convey credentials, tokens or authority by message.
- [x] Restore position and focus for read, save, cancel and expired action. Provide a safe return link if the reader closed. Isolate abandoned and competing attempts.

## Test requirements

Exercise Login 29–30 with separate synthetic origins, blocked windows, wrong channels, close and retry, stale sessions and cancellation. Inspect opener isolation and network destinations. Check focus and zero automatic saves on both paths.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for security-sensitive cross-window Login handoff. The starting commit was `a8da4988a431098a821d90f502220ddfba10da63`.
- The first Chromium assertion timed out waiting for the separate window. The synthetic HTTPS Login now reproduces Login 29–30’s opener isolation and framing policy. The tests in `test/entry-login.test.js` check the top-level window, null opener, network origins, pushed request, waiting dialog, keyboard Escape, Keep reading, Use this tab and the ordinary link when popup or channel creation fails.
- A second SignPuddle window observes only `finished`. Tests send messages from another origin, on obsolete channels and with a proposed outcome. They revoke a returning session before the fresh Entry read and verify that no account action appears. HTTP tests reject invalid window markers and unsafe destinations. The closed-reader test advances Chromium’s clock and follows the localized return link.
- English, Brazilian Portuguese and RTL Arabic runs with JavaScript disabled and enabled cover 390 × 844, 768 × 1024 and 1440 × 900. Tests check keyboard focus, touch targets, scroll restoration, saved search context, matched positions, visit bookmarks, cancellation at both prompts, expiry, restart, confirmation and Back. Sign-in and restart leave zero saves. Explicit confirmation creates one.
- Review reproduced two races by delaying the pushed request and UserInfo. Migration 026 adds a table for the active reader attempt. SignPuddle records the attempt before the push. Session creation consumes that record in the same transaction. Tests exercise dismissal during exchange, retry, competing readers, wrong origin, missing browser binding and stale dismissal. They also cover ordinary return focus and Saved frequency searches with and without a current hit.
- The nginx tests reproduce the missing forwarding rules and verify the new allowlist on the registered hosts and anonymous apex isolation. Release checks cover restricted web grants, denied worker and activity access and removal of active windows on restore. Deployment requires migration 026, the updated web grants and regenerated nginx configuration. No live services or registrations changed.
- The first full check was stopped for review fixes. In `40462f6`, ordinary and window sign-ins share the same reader reservation. A Chromium regression test covers both start orders and verifies that the older callback creates no session. Restore now checks for the new table. The release test also restores an archive without it.
- Final `/code-review` through `40462f6` confirmed all findings resolved on both axes. Standards verified overlapping requests, the closed-reader delay, the shared channel protocol, mixed sign-in paths and restore compatibility. Spec verified competing attempts, dismissal during UserInfo and focus on both paths.
- `npm run check:ticket -- a8da4988a431098a821d90f502220ddfba10da63` passed lint, typechecking, build and all 560 serial tests, including 38 Entry Login tests. Zero failures, cancellations, skips or todos (exit 0). `git diff --check` passed.
