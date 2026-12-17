# S/4 quotation edit (updateQuotation, phase 1)

## Goal

`POST /webhooks/hubspot/updateQuotation` edits, for S/4 tenants, the quotation already created in
S/4HANA from the deal's current line items. B1 behavior is unchanged.

## Scope (phase 1)

- Update quantity and price of existing items, add items, remove items.
- Reject a quotation that is not editable with a `PermanentWebhookError`; no write happens then.
- Header fields are not edited. `editableHeaderFields` (config key `s4SalesDocument`, default `[]`)
  is parsed and exposed but reserved for the header-edit phase.

## Flow (`ProcessHubspotUpdateQuotation`)

1. Resolve the link (`findByDeal`); `sapDocEntry` is required. The flavor comes from the runtime
   context; the B1 path is untouched and never calls the strategy factory.
2. S/4: build the strategy through `salesDocumentStrategyFactory` (same mechanism as creation),
   read the quotation with `getQuotation` (`$expand=to_Item,to_Item/to_PricingElement`).
3. `planS4QuotationLineChanges` (pure) diffs the deal line items against the SAP items:
   - matching is only by HubSpot line item id through `link.lines` (no SKU guessing);
   - quantities and prices are compared numerically (`"1.000"` equals `1`);
   - a line item with a mapping whose material changed is replaced (add new, remove old);
   - new items are numbered `max(existing item numbers) + 10` and built with the same item builder
     as creation (`buildS4QuotationItem`);
   - SAP items unknown to the link are left untouched; planning to remove every item fails.
4. `assertS4QuotationIsEditable` (see assumption below) runs before any write.
5. Writes in the order updates, additions, removals, so a failure never leaves the quotation with
   fewer items than before. A price change PATCHes the existing price condition element
   (`A_SalesQuotationItemPrcgElmnt` is not creatable); it requires the configured
   `priceConditionType` element to exist on the item, otherwise the update fails clearly.
6. Re-read, rewrite `link.lines` from SAP (keeping `hubspotLineItemId`), record `sapAudit`. If a
   write fails after some items were created, the link is refreshed best-effort so a retry does not
   create them twice. No HubSpot write-back.

## Link mapping at creation

For S/4, `link.lines` stores per item: `hubspotLineItemId`, `sapLineNum` (numeric, e.g. 10),
`sku`, `quantity`, `unitPrice` (the rate sent as the price condition, or `null` when none was sent).

## Assumptions to refine with a real edit

- Editable rule: header `OverallSDProcessStatus === 'A'`; an item that must change needs
  `SDProcessStatus === 'A'` and an empty `SalesDocumentRjcnReason`. It lives in
  `assertS4QuotationIsEditable` and its constants.
- Not yet verified against SAP (needs a write): item POST/DELETE and the price element PATCH.
- Item numbers: responses return `"10"`, create payloads and entity keys use `"000010"`. Keys are
  always zero-padded to six digits by one helper; comparisons are numeric. Pricing step and counter
  are echoed exactly as read.
- Header ETag: the weak ETag derives from the header `LastChangeDateTime`. The transport strips
  `__metadata`, so it is not surfaced; phase 1 only touches items (no concurrency property). The
  header-edit phase must extend the transport to return the ETag response header.
- Quotation number: the link stores it as text in `sapDocumentNumber` (set at creation from the
  adapter's `DocumentNumber`, so alphanumeric numbers work). The update flow uses it first and falls
  back to a finite numeric `sapDocEntry`; with neither it fails with a `PermanentWebhookError`
  naming `sapDocumentNumber`. Links created before this field must have it backfilled.
