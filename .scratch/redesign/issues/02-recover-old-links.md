# 02: Recover from missing and old links

**What to build:** Give someone following a broken or retired bookmark a useful way back into Orbit.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** resolved

**User stories:** [Spec 2, 6–7](../spec.md#user-stories)

**Execution profile:** `-p quick`

**Wayfinder:** 17 · Coverage

## Acceptance criteria

- [x] Adapt localized missing, forbidden and unavailable pages to the shared shell with safe browse, retry or sign-in choices where permitted.
- [x] Retain identical missing and hidden responses, including language links. Never reflect an unsafe input or private title.
- [x] Preserve current resolution, cache policy and status for all five Legacy Redirect prefix families, including search, tool and eligible feed targets.

## Test requirements

Follow GET and HEAD through the existing bookmark and navigation fixtures. Compare ambiguous, hidden and absent responses and open a valid non-English destination in the browser.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.2-sol`. The starting commit was `0b92761b2c9beba57f776480a7f46e48c5dc94e6`.
- `test/browse.test.js` checks equal hidden and absent responses for GET and HEAD through Collections, Entries, search and tools. It follows language switches with validated search options, checks that a neutral tool selector keeps the source missing, and verifies that unsafe input and private titles stay out of the response. It also checks localized retired paths, including malformed escapes, and directory outage links that preserve safe filters.
- `test/admin.test.js` checks forbidden settings and permitted browse recovery without a sign-in prompt. Chromium covers forbidden, missing and unavailable pages using synthetic fixtures in pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. The browser checks feedback, keyboard focus, touch language links, retry, Back and horizontal overflow.
- `test/bookmarks.test.js` checks GET and HEAD through nginx for all five Legacy Redirect prefix families with both configured statuses, retained cache policy, search, tools and eligible feeds. It compares absent, hidden and ambiguous response bodies, checks safe recovery during a lookup outage, and opens a valid pt-BR Entry from a legacy bookmark in Chromium.
- Compared the recovery shell with Orbit C at `13509bc`. The shared violet background, white panel styling and Manrope typography use the existing Orbit assets. The mark, sky and font match the reference files byte for byte.
- The Standards and Spec reviewers confirmed their findings were addressed. The fixes consolidate safe language destinations, localize Legacy Redirect lookup failures, and cover malformed URLs and forbidden and unavailable pages.
- One full run timed out in the existing Translate browser test. Translate passed all 18 tests in isolation.
- Final `npm run check:ticket -- 0b92761b2c9beba57f776480a7f46e48c5dc94e6` passed lint, typechecking and all 444 tests with zero failures or skips (exit 0).
