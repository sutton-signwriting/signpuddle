# 46: Upload and inspect a private import

**What to build:** Submit a batch once and inspect validation before choosing whether to proceed.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** ready-for-agent

**User stories:** [Spec 76](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage

## Acceptance criteria

- [ ] Offer the authorized Collection Admin CSV or JSON, create or update and explicit FSW or SWU. Keep private staging, bounded input, localized errors and ordinary submission.
- [ ] Return a private 202 receipt with status link. Deduplicate lost responses. Keep inputs and job atomic on upload and refuse owner, policy or foreign target injection.
- [ ] Show worker validation progress, sample, counts, revision and safe row or field errors. Keep the preview private to the current authorized uploader. Validation alone cannot change an Entry.

## Test requirements

Use multipart HTTP and worker tests across formats, encoding errors, invalid IDs, limits, retries and lost session. Check a second admin cannot read the receipt and no content changes before approval.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
