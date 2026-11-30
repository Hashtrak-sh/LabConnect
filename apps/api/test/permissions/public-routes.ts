// The reviewed allow-list of routes that need no sign-in (P3-05, rule A). A route without
// `AuthGuard` that is not listed here fails `test/permissions/declaration.real.spec.ts`; an entry
// whose route is not served fails it too. Add an entry in the same change as the route, with the
// reason, and the contract must say the same (`security: []`, or a non-bearer scheme).
import type { PublicRoute } from '../support/permissions/declaration-rules.js';

export const PUBLIC_ROUTES: readonly PublicRoute[] = [
  {
    route: 'GET /v1/health',
    reason: 'Liveness probe for the load balancer and CI. Carries no data.',
  },
  {
    route: 'POST /v1/auth/otp/request',
    reason: 'Sign-in step 1: asks for an email code, so it cannot require a session.',
  },
  {
    route: 'POST /v1/auth/otp/verify',
    reason: 'Sign-in step 2: trades the email code for a session, so it cannot require one.',
  },
  {
    route: 'POST /v1/auth/refresh',
    reason:
      'Authenticated by the refresh cookie alone (contract security: refreshCookie), not a bearer token.',
  },
  {
    route: 'POST /v1/webhooks/payments/:gateway',
    reason:
      "The payment gateway's server-to-server callback: no user. The adapter authenticates it by its signature, and the answer never says whether a reference exists.",
  },
  {
    route: 'GET /v1/public/search/labs',
    reason:
      'Anonymous discovery (FR-DIS-01, AC-DIS-01, contract security: []). Reads only public reference data in a read-only transaction with no tenant (SEARCH.md section 4).',
  },
  {
    route: 'GET /v1/public/search/suggest',
    reason:
      'Typeahead for the anonymous search (FR-DIS-01, contract security: []). Suggests only values on public scope lines and public lab sites, read as an anonymous visitor.',
  },
  {
    route: 'GET /v1/public/verify/:verificationCode',
    reason:
      'Public report verification (FR-RPT-08, QR_AND_VERIFICATION §5, contract security: []). A released version verifies with its report numbers, lab site, accreditation, approving Checker and stamped hash only; any other code is NOT_FOUND. Every lookup writes verification_event with a daily-salted IP hash.',
  },
  {
    route: 'GET /v1/public/lab-sites/:siteId',
    reason:
      'Public lab site profile (FR-DIS-06, contract security: []). LabDirectoryService reads only public reference data as an anonymous visitor; hidden and missing sites give the same 404.',
  },
  {
    route: 'GET /v1/public/lab-sites/:siteId/scope',
    reason:
      "A lab site's public scope of accreditation (FR-DIS-06, contract security: []). Public reference data only, read as an anonymous visitor; same 404 rule as the profile.",
  },
  {
    route: 'GET /v1/public/lab-sites/:siteId/prices',
    reason:
      "A bookable site's effective published price list (FR-DIS-06, CD-06, contract security: []). Published prices are public; drafts are never read. Not bookable gives 404.",
  },
  {
    route: 'GET /v1/public/lab-sites/:siteId/slots',
    reason:
      "A bookable site's open drop-off slots (FR-BKG-04, contract security: []). Only slots with capacity left are listed and capacity figures are never returned.",
  },
  {
    route: 'GET /v1/public/taxonomies/:code/nodes',
    reason:
      'Search filter values (FR-DIS-03, contract security: []). Taxonomies are public reference data (TENANT_ISOLATION section 1); only active values are listed.',
  },
  {
    route: 'POST /v1/public/leads',
    reason:
      '"Request a lab" (FR-DIS-07, AC-DIS-04, contract security: []): anyone may leave a lead. The insert runs as an anonymous visitor under the lead_write policy; leads can be read only by the platform team, and nothing is returned.',
  },
];
