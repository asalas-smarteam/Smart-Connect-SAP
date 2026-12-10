# S/4 business partner defaults by distribution channel

When the S/4 integration creates a business partner (BP), the grouping, reconciliation account and
sales-area assignment group depend on the deal's distribution channel. They live in the existing
tenant configuration `s4BusinessPartnerCreation`, under a new `byDistributionChannel` table.

## Shape

```json
{
  "defaults": { "...": "unchanged" },
  "byDistributionChannel": {
    "01": {
      "BusinessPartner": { "BusinessPartnerGrouping": "ZC01" },
      "CustomerCompany": { "ReconciliationAccount": "12100001" },
      "CustomerSalesArea": { "CustomerAccountAssignmentGroup": "01" }
    },
    "02": { "...": "same sub-keys" },
    "03": { "...": "same sub-keys" }
  }
}
```

Each channel entry accepts the same sub-keys as `defaults` (`BusinessPartner`, `BusinessPartnerRole`,
`Customer`, `CustomerCompany`, `CustomerSalesArea`). Absent or malformed values read as empty.

## Behavior

- The channel is `salesArea.distributionChannel` (the document's sales area).
- Precedence, lowest to highest: HubSpot-mapped values, `defaults`, channel overlay. The overlay is
  policy, so the advisor cannot change these values from HubSpot.
- `CustomerCompany` of the overlay is MERGED into the company entry that carries the mapped
  `CompanyCode`, so the code is kept. (`defaults.CustomerCompany` keeps its existing behavior of
  replacing the whole entry.)
- A channel missing from a non-empty table builds the payload exactly as before and logs a warning.
  A tenant without a table is silent.
- Applies to organization and person partners.

## Not covered

Tax classification (`A_CustomerSalesAreaTax`) is not part of the overlay: see task T3 in
`odd/tasks/s4-bp-channel-defaults.md` (blocked, pending a metadata check on the S/4 system).
