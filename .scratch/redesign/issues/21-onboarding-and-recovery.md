# 21: Return after signup or recovery

**What to build:** Keep a valid Entry task through first registration or forgotten-password recovery without exposing another writer’s work.

**Blocked by:** [20: Open Login in place over the reader](20-in-place-window.md)

**Status:** ready-for-agent

**User stories:** [Spec 35–38, 46, 57](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 19 · In place C `7397214`, 22 · Login-only linking, reject `8779aba`

## Acceptance criteria

- [ ] Exercise the same bound return through Login’s six-digit verification, no match, optional linking, partial selection or Skip for now, bypassing profile setup. Keep these prompts entirely on Login.
- [ ] Resume password recovery only through a valid interaction, renewed sign-in and consent. Never open a session from email proof, reset or an Account Claim. Retain standalone recovery when a partner interaction lapses.
- [ ] Restore the same task with separate confirmation or restart. Reject changed partner sessions and stale actions. Keep original drafts private, including after another account signs in.

## Test requirements

Model Login 31–32 at the synthetic issuer with captured mail and controlled time. Follow redirect and window branches, cancellation, reset replacement and session swap. Check returning subject, position, draft isolation and explicit save counts.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
