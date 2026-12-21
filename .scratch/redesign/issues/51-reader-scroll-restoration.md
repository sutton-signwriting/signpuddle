# 51: Keep Reader in place while passage thumbnails load

**Status:** resolved

Follow up on [reading layouts](05-switch-reading-layouts.md). Opening an Entry with Enter and returning with browser Back must restore keyboard focus and the exact Reader list offset. Loading a passage above the viewport must leave both the offset and the focused link's screen position unchanged.

## Verification evidence

- Starting commit `113020d2654f7fe7da80af7ee9652569e9ed21cf`. GitHub Actions run 50702598744 failed at `test/browse.test.js:915` with `2992 !== 2976`. An isolated run initially passed.
- Holding the lazy SVGs in Chromium reproduced the failure twice. The list saved and restored 2976. One passage above the focused link grew from 64 to 80 pixels, increasing the list height from 3667 to 3683 and the offset to 2992.
- The independent Reader test in `test/browse.test.js` failed with `950 !== 934` on the smaller fixture. It checks focus and the exact offset after Back, then releases the passage and checks the offset and link position after decode.
- Reserving the full thumbnail height kept the original reproduction at 3168 before and after loading. The unchanged page-two workflow also passed. The standards review prompted sharing the height between the picture and image rules. The spec review found no gaps.
- On the final CSS, `node --test test/browse.test.js` passed all 34 tests on three consecutive runs. `npm run check:ticket -- 113020d2654f7fe7da80af7ee9652569e9ed21cf` passed lint, typechecking and all 860 tests in `npm test` with zero failures, cancellations or skips.
