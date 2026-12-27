# 55. Keep the page in place while passages load after Back

**Status:** resolved

Follow up on [reading layouts](05-switch-reading-layouts.md) and GitHub Actions run 52057922740. Opening a Split Entry with Enter and returning with browser Back must restore the focused link and page position even when a passage is still loading.

## Verification evidence

- Starting commit `d84573f19a0ee93b41146c50dff4a6038646cd0c`. CI failed the page-two scroll assertion at line 928. The first isolated run passed.
- In the page-two workflow, holding the real passage SVGs on Back after loading them before Enter left the saved position intact in history. At 390 × 844, Cards saved 802px but could scroll only to 777px. The two pictures grew from 144px to 160px and 153px. Without interception, decoding after Back also moved the page from 777px to 792px.
- Reader reserved its list thumbnails but the adjacent preview could shrink. With the SVG pending, the page could scroll only to 468px instead of 690px at 768 × 1024 and 537px instead of 736px at 1440 × 900. The phone list hides the preview. Columns already reserved the passage height at every size.
- Two focused Chromium cases use a fully loaded Split destination and hold the passage on Back. After focus returned, the original template repeatedly failed strict equality with `588 !== 604` in phone Cards and `396 !== 663` in desktop Reader. Both pass with the renderer's height on every results passage. They check the pending image, exact scroll before and after decode, and the focused link's screen position across decode.
- Repeating the page-two probe with the height reserved kept the same offset before Enter, on Back and after decode for all nine layout and viewport combinations. The original page-two assertion and the history script are unchanged.
- Five consecutive serial runs of `test/browse.test.js` passed all 38 tests each with zero failures, skips or cancellations.
- The final `npm run check:ticket` against the starting commit passed lint, typechecking and all 867 tests in `npm test` with zero failures, cancellations or skips.
