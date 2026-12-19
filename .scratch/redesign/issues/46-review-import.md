# 46: Upload and inspect a private import

**What to build:** Submit a batch once and inspect validation before choosing whether to proceed.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** resolved

**User stories:** [Spec 76](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 17 · Coverage

## Acceptance criteria

- [x] Offer the authorized Collection Admin CSV or JSON, create or update and explicit FSW or SWU. Keep private staging, bounded input, localized errors and ordinary submission.
- [x] Return a private 202 receipt with status link. Deduplicate lost responses. Keep inputs and job atomic on upload and refuse owner, policy or foreign target injection.
- [x] Show worker validation progress, sample, counts, revision and safe row or field errors. Keep the preview private to the current authorized uploader. Validation alone cannot change an Entry.

## Test requirements

Use multipart HTTP and worker tests across formats, encoding errors, invalid IDs, limits, retries and lost session. Check a second admin cannot read the receipt and no content changes before approval.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra`. This run used `-p astra` per the ticket’s execution profile for private import staging, deduplicated 202 receipts, uploader-only preview isolation and injection refusal. Starting commit `94b8daa808bb8b04374c1235030990bc59fb058e`.
- The first failing assertion in `test/web-import.test.js` showed approval controls for a forged owner claim. The worker now rejects extra JSON fields, mismatched Collection UUIDs and foreign update IDs. Tests check rollback even when invalid metadata follows a staged batch. `test/interchange.test.js` checks v1 limits, ordered terms, SWU conversion and refusal of owner and level fields.
- Multipart and worker tests check both formats, explicit operation, bad encodings, malformed UTF-8, localized row and field errors, 50 MB boundaries and atomic retries. Concurrent submissions return the same private 202 location and leave one job and one copy of the bytes. Failed queue writes, injected controls and lost authority leave neither jobs nor inputs.
- With validation blocked at row 201, the status page reports 200 checked rows and withholds the sample. After validation it shows the first five Entries in order, totals and both revisions. The tests verify unchanged Entries before approval, isolation from another admin and issuer, and 404 without disclosure when a blocked read loses its grant or session.
- Playwright Chromium runs the ordinary upload and review flow with JavaScript off and on in English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900. It checks retained options, error and receipt focus, touch and keyboard submission, SWU update previews, long text, overflow, locale switching and Back between status pages. A private POST receipt can require resubmission on browser Back. The receipt and job pages link back to the upload form directly.
- All 50 focused tests in `test/interchange.test.js` and `test/web-import.test.js` passed serially (exit 0).
- All three optional `LONG_IMPORT=1` checks passed (exit 0). A 500-Entry batch received its 202 in 36 ms. The worker recovered after termination, retained the validation lease through a 103-second wait, applied a slow batch and rolled back on late session closure.
- Both review axes found that an oversized upload could render private settings after authorization loss and that worker rejection reset the form to Create. New regression checks first reproduced the 413 instead of a denial and the missing operation control. Rechecking the session and admin level protects correction. Failed validation now offers a fresh upload key with the prior operation, format and encoding. The Standards review also led to a single sample eligibility decision and named browser test labels. Nine targeted checks passed after the fixes (exit 0).
- Final `/code-review` of `9a6b024` and `8b9db91` against the starting commit found no outstanding Standards or Spec issues. The ticket check below completes the verification record requested by Standards.
- `npm run check:ticket -- 94b8daa808bb8b04374c1235030990bc59fb058e` passed lint, typechecking, build and all 802 serial tests (exit 0). Zero failures, cancellations, skips or todos. Node emitted experimental SQLite and MockTimers warnings. `git diff --check` passed. All checks used isolated services and synthetic data.
