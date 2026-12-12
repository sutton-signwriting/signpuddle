# 15: Lay out columns and customize SVG and PNG

**Goal:** Let readers print a passage or download a styled sign while preserving the underlying SignWriting.

**Blocked by:** [13: Compose signs and passages with SignMaker and SignText](13-compose-signs-and-passages.md)

**Status:** open

**Model tier recommendation:** default

**Spec:** [Tools](../../../docs/spec.md#tools)

## Acceptance Criteria

- [ ] Use ColumnMaker to set bounded column dimensions and spacing, lay out lanes in reading order, paginate and indicate overflow.
- [ ] Offer Customize controls for scale, padding, color and background. Preview and return matching SVG, PNG and print-ready HTML.
- [ ] Use the same server renderer with or without JS. Validate style values, dimensions and work limits. Check source permissions and keep private outputs out of public caches.
- [ ] Leave canonical FSW unchanged across style changes, download and print.

## Verification notes

Render a multi-lane passage across a page break, inspect print order, image signatures and sizes, then compare stored FSW. Exercise extreme dimensions, unsafe style input and a revoked private link.

Use synthetic fixtures only. Keep real legacy records, credentials and hashes out of tests and ticket evidence.
