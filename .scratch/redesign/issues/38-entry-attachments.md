# 38: Attach, replace and remove media

**What to build:** Manage evidence on the Entry without exposing partial uploads or stale public links.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** ready-for-agent

**User stories:** [Spec 27, 54–55](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [ ] Offer the eligible creator’s first attachment with Add at revision one. Require Edit for later uploads, replacement and confirmed privileged removal. Preserve applicable Site Grant checks.
- [ ] Validate sniffed PNG, GIF, JPEG up to 10 MB and MP4 up to 50 MB. Explain invalid or oversized uploads and retry. Stage privately and recheck target, rights and revision after streaming.
- [ ] Serve only ready files, preserve authorized HEAD and video ranges and withdraw obsolete media and exports safely. Keep originals available on a rejected replacement.

## Test requirements

Exercise media routes, storage and nginx with streaming revocation, stale revision, wrong object, cancellation, invalid bytes, denied range and removal rollback. Check actual served bytes and ordinary upload recovery.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
