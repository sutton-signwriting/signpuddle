# 02: Recover from missing and old links

**What to build:** Give someone following a broken or retired bookmark a useful way back into Orbit.

**Blocked by:** [01: Discover Collections in Orbit](01-discover-collections.md)

**Status:** ready-for-agent

**User stories:** [Spec 2, 6–7](../spec.md#user-stories)

**Execution profile:** `-p quick`

**Wayfinder:** 17 · Coverage

## Acceptance criteria

- [ ] Adapt localized missing, forbidden and unavailable pages to the shared shell with safe browse, retry or sign-in choices where permitted.
- [ ] Retain identical missing and hidden responses, including language links. Never reflect an unsafe input or private title.
- [ ] Preserve current resolution, cache policy and status for all five Legacy Redirect prefix families, including search, tool and eligible feed targets.

## Test requirements

Follow GET and HEAD through the existing bookmark and navigation fixtures. Compare ambiguous, hidden and absent responses and open a valid non-English destination in the browser.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
