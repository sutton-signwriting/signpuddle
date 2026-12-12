# 0002. Server-Rendered No-JS Baseline with Progressive JS Editors

**Status:** accepted
**Source:** SignPuddle grill Q1, Q2, Q3

## Decision

Render all browse, collection, entry, search, admin, and form pages with Express + Nunjucks so every core workflow works without JavaScript and every bookmarkable URL is fast and crawlable. Layer progressive JS using `@sutton-signwriting/core`, `@sutton-signwriting/font-db` (server SVG/PNG), `sgnw-components`, and the modern TS `signmaker` package for visual SignMaker, SignText, ColumnMaker, and Customize workflows, with a plain-FSW textarea fallback when JavaScript is disabled.

v1 parity covers: browse/flags/collections, word/symbol/sign/query/frequency/drilldown search, SignMaker, SignText, Translate, Fingerspeller, ColumnMaker, Customize (SVG/PNG), attached media, and collection admin. Drop `signmail.php` (use shareable links), drop server-side PDF generation (use print-ready HTML/SVG/PNG), and drop SPML writes.
