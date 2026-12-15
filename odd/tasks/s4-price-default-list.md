# s4-price-default-list

Branch: `feat/s4-price-default-list` (worktree `~/smartprojects/Smart-Connect-SAP-worktrees/s4-price-default-list`, from origin/main a5d8cc8)

## Objective
S/4 line item price webhook: a deal that has an associated company or contact but no `idsap` (new customer) is priced with the tenant default price list for the deal sales area, instead of being rejected. A deal with neither a company nor a contact still fails.

## Problem
`S4PriceListLineItemPriceWebhookService.resolveCustomer` returns `null` both when the deal has no company/contact and when it has them without `idsap`. The guard (`s4PriceListLineItemPriceWebhook.service.js` ~L241) rejects both with "Deal has no associated SAP customer". New-customer quotes get no price, and the customer is only created when the quotation is sent, which needs prices first.

## Why
Confirmed with the maintainer 2026-12-08: the rule is "company or contact required; no idsap -> default price list". B1 already behaves this way (`SyncLineItemPrices.js`: no cardCode -> `fallbackPriceList`).

## Scope (S/4 only)
- In: S/4 webhook service, S/4 use case `SyncS4LineItemPricesByPriceList`, S/4 price note text, their tests.
- Out: any B1 file or shared B1 behavior (`lineItemPriceWebhook.service.js`, `SyncLineItemPrices.js`). Do not change B1 behavior.
- Out: BP creation, quotation creation.

## Constraints
- Config already has `s4PriceList.defaultPriceListBySalesArea` and `defaultPriceListType`. No new config keys unless unavoidable (ask first).
- Test first when a runnable deterministic test exists (jest unit tests under tests/unit).
- Technical artifacts in English; the HubSpot note text follows the existing Spanish note style.

## Tasks
- [x] T1 Distinguish "no company/contact" (still an error) from "associated but no idsap" (proceed with no customer) in the S/4 webhook service.
- [x] T2 Use case: with no customer, skip the customer sales-area lookup and price with the default list for the deal sales area; division source to be decided by reading the use case.
- [x] T3 Note text: for the no-customer case, say the price comes from the default list XX (new customer).

## Acceptance
- Deal with company without idsap: line items priced with the default list; no error; note written.
- Deal with company with idsap: unchanged.
- Deal with neither company nor contact: same error as before.
- B1 tests untouched and green.

## Route
Delegated direct: one writer (3 non-trivial files + tests). Trigger: writer trigger (2+ non-trivial files) and preparation trigger.

## Progress
- 2026-12-08 worktree + branch created, CodeGraph indexed, document created.
- 2026-12-08 writer: RED (9 new tests failing) then GREEN (67/67 in the 3 S/4 suites). Webhook sends `customer: null` + `customerWithoutIdsap: true` when company/contact exist without idsap; use case skips `fetchCustomerSalesAreas` and uses `salesArea = {org, channel, division: null}` (S4PriceListClient filter only uses org/channel); note written even on success for a new customer. Full unit suite: 5 pre-existing failures on base (B1 legacy flow, sendMappedItemsToHubspot x3, serviceLayerService); replicateDefaultSapFilters is flaky.

## Next step
Parent: review diff, commit.
