# 42: Find Global Accounts and show Site Grants

**What to build:** Find members and prospective members by name or Community Handle and inspect authorized Site Grants without giving SignPuddle control over them.

**Blocked by:** [41: Review and confirm one Collection Grant](41-review-collection-grant.md)

**External dependency:** Full integration also depends on Login providing an approved account and Site Grant lookup for partners. The SignPuddle adapter and synthetic tests can proceed after 41. Keep live lookup disabled and the ticket open until the provider contract is verified.

**Status:** resolved

**User stories:** [Spec 65–68, 71](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 21 · Split A `1838f40`

## Acceptance criteria

- [x] Use an approved scoped Login lookup for authenticated Collection administrators. Limit matches, disambiguate by account identity and bind the verified same-issuer choice to the existing one-person review. Include Add person for a Global Account new to SignPuddle.
- [x] Display only the selected person’s authorized Site Grants as read-only with a Login link. Distinguish no grants, no match, forbidden and unavailable. Retain the known-account fallback and local mode.
- [x] UserInfo covers only the actor. Never infer another person’s grants, scrape Login or replicate accounts. Recheck authorization after lookup. Keep the feature unavailable without a verified provider contract.

## Test requirements

Use a synthetic scoped provider to test duplicate names, handle matching, a new subject, wrong issuer, unavailable results and revoked Admin. Check read-only grants and no private access from a regional role. Require contract evidence before claiming live support.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.

## Verification evidence

- The Codex session log reports `gpt-6.3-astra` with high reasoning effort. This run used `-p astra` per the execution profile for cross-service Partner Lookup, server-side selection binding, Collection Admin revalidation and privacy boundaries. Starting commit `aecb92d1d9dbb8cb91ef57fbd54ccf2c388ed1b3`.
- Verified the provider contract against read-only Login main `ea3cd0eb48976bc78018b1937929ee192be06b86`. Login’s README, ADR 0016, Partner Lookup spec and ticket 04 document the contract. Ticket 04 records 304/304 tests and 41/41 Partner Lookup tests including nine handoffs on `401d24e`, all exit 0. This is provider evidence from Login, separate from the SignPuddle tests below.
- The first failing HTTP assertion in `test/admin.test.js` received 422 instead of 200 for a valid shared-name search. The synthetic HTTPS service now verifies client authentication and the actor token. The requests assert the exact bodies and fixed paths `/api/v1/partner/accounts/search` and `/api/v1/partner/accounts/site-grants`. Duplicate names, exact handles, the ten-account limit, refinement, foreign issuers, conflicting identities, excessive fields, redirects and malformed responses are covered. No principal is created by search.
- The selection test accepts a choice at 299,999 ms and rejects another at 300,000 ms. It rejects a second session, another administrator or Collection, substitution and replay. A new subject gets one same-issuer reference. Private reads remain denied until a separate review and confirmation produce the audited grant.
- The Site Grant tests verify the selected identity, exact registered site or universal grant and stored country or region. They check read-only display, removal of regional grants for a country-only Collection, no private access from regional Admin, no inspection on prefetch, and distinct no-match, empty-grant, 401, 403, 404, 422, 429 and 503 outcomes. Known-account review still works during an outage.
- Delayed successes and errors are withheld after policy or geography changes, loss of Collection Admin or required Site Admin, expired recent authentication and session closure. The tests use disposable PostgreSQL and synthetic accounts only.
- Playwright Chromium in `test/admin.test.js` covers English, pt-BR and RTL Arabic at 390 × 844, 768 × 1024 and 1440 × 900 with JavaScript off and on. It checks correction, empty results, long duplicate names, keyboard focus, UUID selection, the localized Login link, review, cancellation, touch, Back and overflow.
- `test/login.test.js` checks the default-off switch, staging Access headers, approved staging and www origins, and disabled apex and independent registrations with synthetic transport. `test/nexus-release.test.js` checks migration 039 privileges. No deployment or live lookup was performed. Enable only after per-client Login approval and explicit `OIDC_PARTNER_LOOKUP=true` in the paired deployment.
- A focused run passed 11 of 12 checks. The local-mode fixture rejected a temporary media directory inside the release. An isolated worktree inside SignPuddle with sibling temporary storage kept media outside the release and all 30 tests in `test/local.test.js` passed (exit 0). The same layout is used for the ticket check. A local Node preload redirects hardcoded temporary directory prefixes to the workspace’s temporary directory without changing tracked tests.
- The first `/code-review` of `434c023` found lost safe input on 422, incomplete denial and deployment checks, missing localized browser error coverage and duplicated sign-in recovery. HTTP and Chromium reproduced the cleared handle. `53a50b0` preserves bounded non-email input and uses the localized Collection as the allowed sign-in return. All 11 focused Partner Lookup tests passed (exit 0).
- The next Standards review flagged the disabled search POST’s unverified response body. I stopped the first ticket check between files after 24 passing tests. The focused regression passed (exit 0). `ddbe9c4` checks the POST itself for disclosures and verifies that no choices were stored.
- Final `/code-review` from `aecb92d` through `ddbe9c4` reported zero outstanding Standards findings and zero outstanding Spec findings.
- `npm run check:ticket -- aecb92d1d9dbb8cb91ef57fbd54ccf2c388ed1b3` on `ddbe9c4` passed lint, typechecking, build and 859/859 serial tests (exit 0). No failures, cancellations, skips or todos. Node emitted experimental SQLite and MockTimers warnings. `git diff --check` passed.
