# 15: Lay out columns and customize SVG and PNG

**Goal:** Let readers print a passage or download a styled sign while preserving the underlying SignWriting.

**Blocked by:** [13: Compose signs and passages with SignMaker and SignText](13-compose-signs-and-passages.md)

**Status:** resolved

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default profile)

**Model tier recommendation:** default

**Spec:** [Tools](../../../docs/spec.md#tools)

## Acceptance Criteria

- [x] Use ColumnMaker to set bounded column dimensions and spacing, lay out lanes in reading order, paginate and indicate overflow.
- [x] Offer Customize controls for scale, padding, color and background. Preview and return matching SVG, PNG and print-ready HTML.
- [x] Use the same server renderer with or without JS. Validate style values, dimensions and work limits. Check source permissions and keep private outputs out of public caches.
- [x] Leave canonical FSW unchanged across style changes, download and print.

## Verification notes

Render a multi-lane passage across a page break, inspect print order, image signatures and sizes, then compare stored FSW. Exercise extreme dimensions, unsafe style input and a revoked private link.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.

## Verification results

- Typechecking and all 150 tests passed locally. The first run saw a Chromium network change during a Login test. It passed in isolation and in the final suite.
- With JavaScript off and on, Chromium printed the synthetic passage on two A4 pages. Tests checked lane positions, punctuation, spacing, overflow and reading order. The print view and SVG download matched the preview. The PNG had the expected signature and dimensions. A pixel check confirmed the line and background colors.
- Oversized images, excessive passages, unsafe colors and invalid dimensions were rejected. Stored FSW stayed unchanged. Revoking a private Collection Grant blocked both downloads and the print view. Responses used private, no-store caching.

## Standards

Review found no documented violations. The renderer now decodes page data, both size checks share a calculation and Entry and tool links share a field mapping. The locale issue below also surfaced in this review.

## Spec

Review found that full-width signs lost lane offsets and locale changes dropped the selected Entry. The fixes reserve lane space and retain a validated Entry ID across locale and sign-in links. Regression checks also cover punctuation whose coordinates would otherwise give a zero-size image.
