# 38: Attach, replace and remove media

**What to build:** Manage evidence on the Entry without exposing partial uploads or stale public links.

**Blocked by:** [04: Read and share a Split Entry](04-read-split-entry.md)

**Status:** resolved

**User stories:** [Spec 27, 54–55](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage, 20 · Split Entry `3f5d433`

## Acceptance criteria

- [x] Offer the eligible creator’s first attachment with Add at revision one. Require Edit for later uploads, replacement and confirmed privileged removal. Preserve applicable Site Grant checks.
- [x] Validate sniffed PNG, GIF, JPEG up to 10 MB and MP4 up to 50 MB. Explain invalid or oversized uploads and retry. Stage privately and recheck target, rights and revision after streaming.
- [x] Serve only ready files, preserve authorized HEAD and video ranges and withdraw obsolete media and exports safely. Keep originals available on a rejected replacement.

## Test requirements

Exercise media routes, storage and nginx with streaming revocation, stale revision, wrong object, cancellation, invalid bytes, denied range and removal rollback. Check actual served bytes and ordinary upload recovery.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for media sniffing/size validation, private staging, streaming revocation/revision rechecks, and safe withdrawal. Starting commit `764a6de67b8ce1c5e06abd256fac08553d8b29dd`.
- The first failing HTTP assertion in `test/media.test.js` found an Attach file control for a creator with Add on a revision-one Entry that already had media. The form and the locked write now require an empty attachment history for this exception. The suite checks creator versus owner, later uploads, Edit, Site Grants, confirmation, recent sign-in, CSRF, crossed targets and unchanged bytes on denial.
- `test/media-storage.test.js` passes generated PNG, GIF, JPEG and MP4 samples through staging and checks spoofed declarations, malformed bytes, interrupted streams, exact 10 MB and 50 MB limits and the next byte. The HTTP suite observes private file permissions during streaming, cancellation cleanup, changed revisions, changed objects and revoked access, including revocation before an invalid file could reopen a private retry form.
- `test/media.test.js` checks authorized HEAD, exact video ranges, hidden range metadata on denial, ready-only access, stale retry conflicts and actual original bytes after rejected replacements. `test/write-auth.test.js` checks expiry at the storage lock, rollback after withdrawal and a concurrent visibility restriction.
- Chromium exercises English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. Tests cover Back, long filenames, keyboard and touch control, invalid uploads, ordinary replacement retry, rendered images, removal confirmation, overflow and focused feedback that clears on reload.
- A forced audit failure in the media HTTP suite checks that nginx serves identical image and CSV bytes after removal rolls back. A successful retry makes both URLs return 404. The replacement tests also check that stale URLs and export generations retire and a rejected change leaves the old generation intact.
- The first combined run exposed an assumption about an empty staging directory. The rejection test now checks the original inventory so it also verifies preservation of another active upload.
- The focused run of the media storage, media HTTP and Collection Write Authorization suites passed all 66 tests (exit 0).
- Standards review of `bfd6dfe` identified missing assertions for disclosure on revocation and damaged media at revision one, plus a readability issue in the locale fixtures. Spec review found that the deployed proxy stripped completion feedback and returned a generic 413 above 51 MiB. `085753f` addresses both reviews. The 29 media tests and six nginx tests passed (exit 0).
- `test/nexus-nginx.test.js` checks completion cookie forwarding and sends a 55,000,000-byte Content-Length for initial uploads and replacements. The rendered proxy rejects them with localized limits, a safe Entry link and no forwarded credentials or request body. Standards recheck found a missing Content Security Policy on this response. `cbc8c9e` adds the shared policy and its regression assertion. Both oversized-upload tests passed (exit 0).
- Cumulative `/code-review` through `cbc8c9e` reported zero outstanding Standards findings and zero outstanding Spec findings. `git diff --check` passed.
- Restarted the ticket check after the policy fix. `npm run check:ticket -- 764a6de67b8ce1c5e06abd256fac08553d8b29dd` passed lint, typechecking, build and all 722 serial tests (exit 0). No failures, cancellations, skips or todos.
- Node emitted experimental SQLite and MockTimers warnings. Two `Session cleanup unavailable` messages appeared during passing passage-authoring tests. Both JavaScript modes passed again in isolation without the messages (exit 0).
- All checks used synthetic data and isolated services. Deployment needs the updated app and regenerated nginx configuration, validated with `nginx -t` before reload. No deployment was performed.
