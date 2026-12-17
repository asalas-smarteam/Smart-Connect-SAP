# S/4 quotation edit (counter-proposal stage)

Branch: `feat/s4-update-quotation` (from `origin/main` 6bbdaf4). Never pushed, merged or deployed without the user's say-so.

## Objective

Let a seller edit a quotation that was already sent to S/4HANA, driven by a HubSpot workflow that
calls the existing `POST /webhooks/hubspot/updateQuotation` route when the deal enters the
counter-proposal stage. Today that route only works for the B1 flavor.

## Phase 1 scope (agreed with the user)

- Edit quantity and price of existing lines.
- Add and remove lines.
- Reject with a clear error when the quotation is no longer editable.
- Header fields are NOT edited in phase 1. They are prepared as a per-tenant config list
  (`editableHeaderFields`, empty by default); the user decides which fields later (Incoterm included).

## Constraints

- Generic code; behavior activated by per-tenant configuration. No tenant names in code, docs or commits.
- Integration is transport: never modify or truncate client data; validate and fail with a clear error.
- Existing B1 `updateQuotation` behavior must not change.
- Tests first where a runnable deterministic test exists (jest, `NODE_OPTIONS=--experimental-vm-modules`).

## Findings from exploration (path evidence)

- Route and dispatch: `src/interfaces/http/routes/webhook.routes.js:25`, `src/composition/webhook-processing.composition.js:164-179`.
- B1-only use case: `src/application/use-cases/ProcessHubspotUpdateQuotation.js` (GET, `assertQuotationIsPatchable`, `buildQuotationLineUpdates`, PATCH, rewrite `link.lines`).
- S/4 adapter only creates: `src/infrastructure/sap/salesDocuments/S4SalesDocumentAdapter.js:65`.
- Transport supports PATCH/DELETE and CSRF refresh (`S4GatewayTransport.js:13,147-213`); no ETag / `If-Match` handling anywhere.
- S/4 line number is positional: `SalesQuotationItem = (index+1)*10` padded to 6 (`s4-sales-document-builder.service.js:152`).
- `SapDocumentLink.lines` stores `hubspotLineItemId`, `sapLineNum`, `unitPrice`, but on S/4 it is filled by index with `unitPrice` null (`ProcessHubspotCreateQuotation.js:378-394`).

## Tasks

- [x] T1 Read-only check in the non-production S/4 (done 2026-12-17, GET only). Facts observed:
  - `GET A_SalesQuotation('<id>')?$expand=to_Item,to_Item/to_PricingElement` works and returns a weak ETag (`W/"datetimeoffset'...'"`) based on `LastChangeDateTime`, the only property with `ConcurrencyMode="Fixed"` in the whole service. So a header PATCH needs `If-Match`; item sets declare no concurrency property.
  - `OverallSDProcessStatus` of an open quotation is `A`; items carry `SDProcessStatus` `A` and `SalesDocumentRjcnReason`.
  - Item keys come back as `10` (not `000010`); pricing elements carry `PricingProcedureStep`/`PricingProcedureCounter` (e.g. ZPR0 step 11 counter 1) next to system conditions (AZWR, MWST).
  - `A_SalesQuotation` and `A_SalesQuotationItem` declare no `sap:updatable`/`deletable`/`creatable` restriction; `A_SalesQuotationItemPrcgElmnt` and `A_SalesQuotationPrcgElmnt` are `creatable="false"` (a price is edited by PATCHing the existing ZPR0 element, not by creating one).
  - Function imports: only `releaseApprovalRequest`, `rejectApprovalRequest`.
  - Write checks (non-production system, one authorized write at a time, 2026-12-17), all on a throwaway test quotation, now restored to its original quantity 1 and ZPR0 0.65:
    - PATCH of the existing ZPR0 element (step 11, counter 1) is accepted without `If-Match`; the item `NetAmount` and the header `TotalNetAmount` are recalculated.
    - PATCH of the item `RequestedQuantity` is accepted without `If-Match` and recalculates the amounts.
    - POST of a new item (with a nested ZPR0 element) to `to_Item` works only when the body also carries `SalesQuotation`; without it the service answers 400 "Falta ID de documento de ventas" (fixed in the adapter, commit f4e2749).
    - DELETE of an item is accepted and the total returns to its previous value.
    - Header `LastChangeDateTime` advances on every successful write.
  - Still not verified: which statuses make a quotation non-editable (only `A` was seen).
- [x] T2 Persist the S/4 line mapping at creation (`hubspotLineItemId` to `SalesQuotationItem`, unit price) in `SapDocumentLink.lines`.
  - Evidence: commit f696baf; RED: link unitPrice was 0 for an unpriced S/4 line, GREEN after the change; processQuotationFlows suite 65/65.
- [x] T3 S/4 adapter: `getQuotation` (header, items, pricing elements, ETag) and `updateQuotation` primitives (PATCH with `If-Match`, POST item, DELETE item).
  - Evidence: commit 6b79e8c; new s4SalesDocumentAdapterEdit.test.js (RED: suite could not import the helpers), GREEN 30/30 adapter tests. Transport unchanged (`headers` already passes `If-Match` when needed).
- [x] T4 Pure S/4 line-diff builder: update quantity/price, add, remove, matched through the link mapping.
  - Evidence: commit e163f54; s4QuotationLineDiff.test.js RED (module missing), GREEN 21/21; builder item helper extracted, builder suite 42/42.
- [x] T5 Make `ProcessHubspotUpdateQuotation` flavor-aware through the sales-document strategy factory, keeping the B1 path unchanged.
  - Evidence: commit b9de094; 7 new S/4 update tests RED (6 failing before), GREEN 72/72 in processQuotationFlows; composition wiring guard added.
- [x] T6 Config `editableHeaderFields` (empty default) in the sales-document config repository.
  - Evidence: commit 8a612b3; repository tests updated and extended, 47/47.
- [x] T7 Tests, spec doc, conventional commits, then PR against `main` only when the user asks.
  - Evidence: spec docs/superpowers/specs/2026-12-17-s4-update-quotation.md; full suite run once, see Progress.

- [x] T8 Alphanumeric quotation numbers: `SapDocumentLink.sapDocumentNumber` (String) stored at creation, used first by the S/4 update path (fallback numeric `sapDocEntry`, else a clear error). Evidence: commit 2304aee; 4 new tests RED (4 failed) then 76/76. Links created before this commit need `sapDocumentNumber` backfilled.

## Acceptance criteria

- With the S/4 flavor, `updateQuotation` changes quantities and prices of existing lines, adds new lines and removes deleted ones, and rewrites the link mapping.
- A non-editable quotation fails with a permanent, descriptive error and performs no writes.
- B1 behavior and tests are unchanged.

## Progress / evidence

- T2-T7 implemented with unit tests and fakes only (nothing written to SAP, Mongo or HubSpot). Full suite: only environmental failures (Redis down: internalTenant, serviceLayerService, lineItemPriceWebhook; sendMappedItemsToHubspot known); replicateDefaultSapFilters is flaky under full load and passes alone.
- Pending with user authorization: a real edit against the non-production S/4 to confirm item POST/DELETE, the price element PATCH and the non-editable statuses.

## Next step

Verify the unverified writes against the non-production S/4 (with authorization), refine the editable rule, then open the PR against `main` when the user asks.

## Delivery

Strategy `ask-on-risk`. Forecast about 600-800 authored lines; slice into two PRs against `main` if it exceeds the budget.
