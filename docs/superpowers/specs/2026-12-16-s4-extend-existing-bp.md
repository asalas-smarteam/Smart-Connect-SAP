# S/4 extend an existing business partner to the deal's company code and sales area

Client rule: new customers are created only in the deal's company code (unchanged). When the
business partner ALREADY EXISTS but lacks data for the deal's company code and/or sales area, the
integration extends it BEFORE the quotation is created, copying from the partner's own existing
data: reconciliation account, payment terms (company level) and payment terms + customer pricing
procedure (sales-area level).

## Configuration

Optional block inside the `s4BusinessPartnerCreation` configuration value. Absent or invalid means
disabled: behavior is identical to before and no extra request is made.

```json
{
  "extendExisting": {
    "enabled": true,
    "companyFields": ["ReconciliationAccount", "PaymentTerms"],
    "salesAreaFields": ["PaymentTerms", "CustomerPricingProcedure"]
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
   entry) and `POST /API_BUSINESS_PARTNER/A_CustomerSalesArea`. No entry to copy from: permanent
   error.
6. Company is done before sales area. Idempotent: when both exist there are no writes. SAP write
   errors propagate unchanged; nothing is cached or retried.

The result (`extended.company`, `extended.salesArea`) is added to the business-partner response
payload of the audit trail.

## Not verified yet

The entity names (`A_Customer`, `A_CustomerCompany`, `A_CustomerSalesArea`, `to_CustomerCompany`,
`to_CustomerSalesArea`) and the field names (`ReconciliationAccount`, `PaymentTerms`,
`CustomerPricingProcedure`) are the standard S/4 `API_BUSINESS_PARTNER` names. They are NOT yet
verified against the tenant's `$metadata`. For that reason the copyable field lists are
configuration-driven, so a wrong or missing field is fixed in configuration without a deploy. The
first validation must be done against the NON-PRODUCTION system, with `enabled` turned on only
there.
