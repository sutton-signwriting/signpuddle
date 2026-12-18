# 20: Open Login in place over the reader

**What to build:** Keep the Entry in view while Login handles credentials in a separate window.

**Blocked by:** [19: Confirm or restart a returned save](19-confirm-return-save.md)

**Status:** ready-for-agent

**User stories:** [Spec 32–34, 37–38](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 19 · In place C `7397214`

## Acceptance criteria

- [ ] Open an isolated top-level Login window with no opener, accessible waiting state, Keep reading and Use this tab. Never frame Login. Follow the ordinary link when scripts, channels or popup creation fail.
- [ ] Use a random per-attempt same-origin BroadcastChannel. Send only a completion notification from the partner callback. Reload current session and task before showing an outcome. Never convey credentials, tokens or authority by message.
- [ ] Restore position and focus for read, save, cancel and expired action. Provide a safe return link if the reader closed. Isolate abandoned and competing attempts.

## Test requirements

Exercise Login 29–30 with separate synthetic origins, blocked windows, wrong channels, close and retry, stale sessions and cancellation. Inspect opener isolation and network destinations. Check focus and zero automatic saves on both paths.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
