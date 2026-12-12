# 16: Attach media and enforce visibility on downloads

**Goal:** Let writers attach images or video and let authorized readers view or seek through them safely.

**Blocked by:** [09: Resume a draft and publish an Entry](09-resume-and-publish-drafts.md)

**Status:** open

**Model tier recommendation:** astra-high

**Spec:** [Media and publication](../../../docs/spec.md#media-and-publication)

## Acceptance Criteria

- [ ] Stream and sniff PNG, GIF, JPG/JPEG up to 10 MB and MP4 up to 50 MB. Reject spoofed, oversized or invalid content. Store opaque keys and metadata behind a portable disk adapter outside the release.
- [ ] Authorize upload, completion, replacement and deletion against the parent. Reconcile failed writes, orphan bytes and abandoned staging objects.
- [ ] Publish only ready public files through nginx. Serve private GET, HEAD and Range through the app with no-store, safe MIME, disposition, length and video range responses.
- [ ] Withdraw public files before restriction, archive or deletion. Prevent stale workers, caches and old paths from reopening withdrawn files.

## Verification notes

Check byte boundaries, forged paths and type mismatches. Compare nginx and app requests for public, private and deleted media. Test valid and invalid ranges, interrupted upload and a publication race with a visibility change.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
