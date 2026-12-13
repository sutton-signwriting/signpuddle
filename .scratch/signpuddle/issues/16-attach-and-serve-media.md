# 16: Attach media and enforce visibility on downloads

**Goal:** Let writers attach images or video and let authorized readers view or seek through them safely.

**Blocked by:** [09: Resume a draft and publish an Entry](09-resume-and-publish-drafts.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — security-critical media uploads, MIME sniffing, and public/private visibility enforcement)

**Model tier recommendation:** astra-high

**Spec:** [Media and publication](../../../docs/spec.md#media-and-publication)

## Acceptance Criteria

- [x] Stream and sniff PNG, GIF, JPG/JPEG up to 10 MB and MP4 up to 50 MB. Reject spoofed, oversized or invalid content. Store opaque keys and metadata behind a portable disk adapter outside the release.
- [x] Authorize upload, completion, replacement and deletion against the parent. Reconcile failed writes, orphan bytes and abandoned staging objects.
- [x] Publish only ready public files through nginx. Serve private GET, HEAD and Range through the app with no-store, safe MIME, disposition, length and video range responses.
- [x] Withdraw public files before restriction, archive or deletion. Prevent stale workers, caches and old paths from reopening withdrawn files.

## Verification notes

Check byte boundaries, forged paths and type mismatches. Compare nginx and app requests for public, private and deleted media. Test valid and invalid ranges, interrupted upload and a publication race with a visibility change.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification evidence

- Implemented in `4d1c735` and reviewed against `7a95cbd`. Follow-up fixes landed in `1f5681e`.
- `npm run typecheck`, `npm run build && node --test test/media*.test.js test/local.test.js` and `npm test` passed. The final suite ran 173 tests on Node 22 with synthetic fixtures, disposable PostgreSQL 17, a non-owner web role, Chromium and nginx 1.28.
- Tested valid JPEG and MP4 at 10,000,000 and 50,000,000 bytes and rejected an extra byte. Checked forged paths, mismatched types, malformed content, aborted HTTPS multipart uploads, failed writes, missing mounts, damaged originals, abandoned staging files and orphan cleanup.
- Chromium exercised attach, replace and remove with JS on and off. HTTPS tests covered grant revocation during upload, cross-issuer and cross-Collection denial, confirmation, stale forms, private HEAD and video 206/416 responses. The creator can use add for the first attachment at Entry revision 1. Subsequent writes require edit.
- Ran `nginx -t` in disposable containers and checked anonymous image and video downloads, seeking, withdrawal before restriction, reopening with a new URL, archive, replacement and deletion. Paused a publisher, terminated its PostgreSQL connection and confirmed that the old path still returned 404 after restriction.

## Standards

The review of the initial commit identified eight compliance gaps and two maintainability concerns. The most serious gap let mixed-case UUIDs bypass withdrawal on a case-sensitive filesystem. The follow-up normalized IDs, fixed local step-up, exact action roles, multipart 413 responses, CSP and damage handling, extended issuer, Collection and JS coverage, and corrected anonymous grants. It also shared the initial attachment rule and clarified the publication callback name.

## Spec

The review identified six findings. The most serious was the risk of publication after losing the database lock. A per-Collection filesystem lock now protects file switches across disconnects. The fixes also check Site Grants before staging and on completion, choose the role by action, canonicalize UUIDs and quarantine damaged files pending verified restoration. The additional FFmpeg resource limits are intentional and documented. Some files within the byte limits can exceed those limits.

## Deployment checks

Follow the Entry media section of README.md for migration 012, grants, FFmpeg, util-linux, the dedicated MEDIA_ROOT, read-only nginx mount and scheduled `npm run reconcile-media`. On staging verify the actual service permissions, restore a matched database and media snapshot, check the Access gate, purge old caches and verify cache bypass and withdrawal through the edge. No live service or cache changes were made.
