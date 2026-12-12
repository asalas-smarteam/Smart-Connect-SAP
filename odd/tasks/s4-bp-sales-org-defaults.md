# s4-bp-sales-org-defaults

Branch: `feat/s4-bp-sales-org-defaults` (from `origin/main` 17e71b0). Worktree:
`~/smartprojects/Smart-Connect-SAP-worktrees/s4-bp-sales-org`.
Status: implemented 2026-12-11, one work-unit commit, not pushed.

## Objective

Business-partner creation in S/4 must derive sales office, supplying plant, company code and tax
departure country from the deal's sales organization instead of fixed values in `defaults`.

## Problem

`s4BusinessPartnerCreation.defaults` hardcodes those values, so it only works for one country. A tenant
selling through several sales organizations needs one row per organization.

## Scope

In: `bySalesOrganization` overlay (same sub-keys as `defaults`), read by the config repository and
applied by the BP payload builder, plus tax composition by category.
Out: any change to the channel overlay table contents, B1 paths, SAP or Mongo writes.

## Constraints

- Integration is transport: validate and fail with a clear message, never guess a default country.
- Empty or missing table means the feature is unused: payload unchanged, silent.
- No tenant or customer names in code, commits or docs (use "a tenant").
- Read-only against SAP and Mongo; the Mongo config change is handed to the user as text.

## Tasks

- [x] T1 Config repository: normalize `bySalesOrganization` like channel overlays; default `{}`. Test first.
- [x] T2 Payload builder: org overlay between mapped values and channel overlay for BusinessPartner,
  Customer, CustomerCompany (merged), CustomerSalesArea; unknown org with a non-empty table throws
  `PermanentWebhookError` naming it. Test first.
- [x] T3 `to_SalesAreaTax` merged by `CustomerTaxCategory` across layers. Test first.
- [x] T4 Docs: `docs/superpowers/specs/2026-12-11-s4-bp-sales-org-defaults.md`.

## Route declaration

Delegated direct: one bounded writer for T1-T4 (4 non-trivial files incl. tests; mapping done by the
parent). Parent re-runs the focused tests.

## Authorized scope

Allowed edit surfaces: `src/infrastructure/config/S4SalesDocumentConfigRepository.js`,
`src/domain/business-partners/s4-business-partner-payload.service.js`,
`tests/unit/domain/s4BusinessPartnerPayload.test.js`,
`tests/unit/infrastructure/s4SalesDocumentConfigRepository.test.js`,
`tests/unit/domain/s4BusinessPartnerSalesOrganization.test.js`, this file, `docs/`.

## Acceptance criteria

- A row for the deal's organization fills the four values; the mapped `CompanyCode` handling matches the
  channel overlay (merge, not replace).
- Org country and channel classification end up in one tax entry.
- A tenant without the table gets the same payload as before.
- New tests observed RED before GREEN; existing tests stay green.

## Checks

`NODE_OPTIONS=--experimental-vm-modules npx jest tests/unit/domain tests/unit/infrastructure/s4SalesDocumentConfigRepository.test.js`, then `npm test`.

## Delivery

About 300 authored changed lines including tests: one PR, no chain. Strategy `ask-on-risk`.

## Progress

2026-12-11:
- RED observed: 15 failing (9 new payload tests, 3 new repository tests, 3 existing repository
  equality tests that now expect `bySalesOrganization: {}`).
- GREEN: domain + repository suites 64 suites / 1282 tests passing.
- Behavior note: `to_SalesAreaTax` from `defaults`, mapped values and the channel overlay is now merged
  by category instead of the last layer replacing the whole array (only differs when layers carry
  different categories).
- Full `npm test`: 9 failures in 4 suites (lineItemPriceWebhook, sendMappedItemsToHubspot, serviceLayerService, integration/internalTenant), identical on a clean origin/main (verified by stash).
Next step: parent review.
