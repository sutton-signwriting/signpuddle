# 42: Find Global Accounts and show Site Grants

**What to build:** Find members and prospective members by name or Community Handle and inspect authorized Site Grants without giving SignPuddle control over them.

**Blocked by:** [41: Review and confirm one Collection Grant](41-review-collection-grant.md)

**External dependency:** Full integration also depends on Login providing an approved account and Site Grant lookup for partners. The SignPuddle adapter and synthetic tests can proceed after 41. Keep live lookup disabled and the ticket open until the provider contract is verified.

**Status:** ready-for-agent

**User stories:** [Spec 65–68, 71](../spec.md#user-stories)

**Execution profile:** `-p astra`

**Wayfinder:** 21 · Split A `1838f40`

## Acceptance criteria

- [ ] Use an approved scoped Login lookup for authenticated Collection administrators. Limit matches, disambiguate by account identity and bind the verified same-issuer choice to the existing one-person review. Include Add person for a Global Account new to SignPuddle.
- [ ] Display only the selected person’s authorized Site Grants as read-only with a Login link. Distinguish no grants, no match, forbidden and unavailable. Retain the known-account fallback and local mode.
- [ ] UserInfo covers only the actor. Never infer another person’s grants, scrape Login or replicate accounts. Recheck authorization after lookup. Keep the feature unavailable without a verified provider contract.

## Test requirements

Use a synthetic scoped provider to test duplicate names, handle matching, a new subject, wrong issuer, unavailable results and revoked Admin. Check read-only grants and no private access from a regional role. Require contract evidence before claiming live support.

Use synthetic data only and isolate all test services. Check the localized flow in Playwright Chromium with JavaScript off and on, including pt-BR and RTL Arabic at phone, tablet and desktop sizes. Verify keyboard focus and readable feedback. Follow the [spec testing decisions](../spec.md#testing-decisions) and record the ticket check against the starting commit.
