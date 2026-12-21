# S/4 extend an existing business partner to the deal's company code and sales area

Client rule: new customers are created only in the deal's company code (unchanged). When the
business partner ALREADY EXISTS but lacks data for the deal's company code and/or sales area, the
integration extends it BEFORE the quotation is created, copying from the partner's own existing
data: reconciliation account, payment terms (company level) and payment terms + customer pricing
procedure plus the mandatory sales-area fields (currency, supplying plant, shipping condition,
sales group, account assignment group).

## Configuration

Optional block inside the `s4BusinessPartnerCreation` configuration value. Absent or invalid means
disabled: behavior is identical to before and no extra request is made.

```json
{
  "extendExisting": {
    "enabled": true,
    "companyFields": ["ReconciliationAccount", "PaymentTerms"],
    "salesAreaFields": [
      "Currency", "SupplyingPlant", "ShippingCondition", "CustomerPaymentTerms",
      "CustomerAccountAssignmentGroup", "CustomerPricingProcedure"
    ]
  }
}
```

- `enabled` must be the literal boolean `true`.
- The field lists are optional; when omitted (or empty/invalid) the values above are used.
  Entries that are not non-empty strings are dropped.

Activation example (generic keys):

```js
db.Configurations.updateOne(
  { key: "s4BusinessPartnerCreation" },
  { $set: { "value.extendExisting": { enabled: true } } }
)
```

## Behavior

Runs only when the partner was FOUND (by the primary field or the fallback field); a partner that
was just created is never extended.

1. Resolve the deal's company code with the same layering used at creation:
   channel overlay > sales-organization overlay > `defaults` (`personDefaults` for person partners),
   reading `CustomerCompany.CompanyCode` (`resolveS4CompanyCode`). If it cannot be resolved the
   company extension is skipped with a warning (it does not fail).
2. If the sales area (organization, channel, division) is incomplete the sales-area extension is
   skipped.
3. Read `GET /API_BUSINESS_PARTNER/A_Customer('<BP>')?$expand=to_CustomerCompany,to_CustomerSalesArea`.
   A 404 means the partner is not a customer: permanent error (this feature cannot extend it).
4. Company: when no `to_CustomerCompany` entry has the deal's company code, copy the configured
   `companyFields` (non-empty values only) from the first existing entry and
   `POST /API_BUSINESS_PARTNER/A_CustomerCompany` with `{ Customer, CompanyCode, ...copied }`.
   No entry to copy from: permanent error.
5. Sales area: when no `to_CustomerSalesArea` entry matches organization + channel + division, copy
   the configured `salesAreaFields` from an entry of the same sales organization (else the first
   entry), apply the creation-config overlays on top, and
   `POST /API_BUSINESS_PARTNER/A_CustomerSalesArea`. No entry to copy from: permanent error.
   - Overlay precedence: copied values < `bySalesOrganization[org].CustomerSalesArea` <
     `byDistributionChannel[channel].CustomerSalesArea` (the creation builder's order). Only
     non-empty string values apply (nested values such as `to_SalesAreaTax` are skipped), even
     when the key is not in `salesAreaFields`. `Customer`, `SalesOrganization`,
     `DistributionChannel` and `Division` are always the deal's.
   - The sales group is never copied: a group is only valid for its own sales office, and omitting
     it fails the mandatory `VKGRP` check. `SalesGroup` comes from the overlays
     (`bySalesOrganization[org].CustomerSalesArea.SalesGroup`, the channel overlay wins). When none
     resolves, a permanent error names the sales organization and that config path, before any
     POST (the company code is not extended either). An already existing sales area needs none.
   - Every other field of `salesAreaFields` must end up non-empty; otherwise a permanent error names
     the missing fields, the customer and the sales area, and nothing is written (the sales area
     is validated before the company POST too).
   - The company extension copies the configured fields from the customer, then the creation
     config's `CustomerCompany` overlays (channel over sales organization, `CompanyCode` excluded)
     win, so the reconciliation account comes from the configured channel/organization when one is
     set; payment terms stay copied unless an overlay defines them. The sales-area `Currency` is
     the deal's currency (`salesArea.currency`, from the mapped `TransactionCurrency`) applied
     last; without a deal currency the copied value is kept.
   - Note the name difference: `A_CustomerCompany` uses `PaymentTerms`, `A_CustomerSalesArea` uses
     `CustomerPaymentTerms`.
6. Company is done before sales area. Idempotent: when both exist there are no writes. SAP write
   errors propagate unchanged; nothing is cached or retried.

The result (`extended.company`, `extended.salesArea`) is added to the business-partner response
payload of the audit trail.

## Verification status

Confirmed from a real non-production response: the `A_Customer` expand shape
(`to_CustomerCompany`, `to_CustomerSalesArea`), the `A_CustomerCompany` read names
(`ReconciliationAccount`, `PaymentTerms`), the `A_CustomerSalesArea` read names (`Currency`,
`CustomerAccountAssignmentGroup`, `CustomerPaymentTerms`, `CustomerPricingProcedure`, `SalesGroup`,
`SalesOffice`, `ShippingCondition`, `SupplyingPlant`, ...), and the mandatory sales-area fields SAP
demands on creation (currency, supplying plant, shipping condition, payment terms, sales group,
account assignment group; error `CVI_API/003` + `FSBP_GENERIC/008`). The first default list used
`PaymentTerms` for the sales area, which does not exist there, so SAP rejected the POST.

Still NOT confirmed: that the POST bodies of `A_CustomerCompany` / `A_CustomerSalesArea` accept
exactly these names. The copyable field lists stay configuration-driven so a wrong name is fixed in
configuration without a deploy. Validate against the NON-PRODUCTION system first.
