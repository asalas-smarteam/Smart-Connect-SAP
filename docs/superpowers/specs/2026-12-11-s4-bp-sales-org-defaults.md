# S/4 business partner defaults by sales organization

Country-dependent values (sales office, supplying plant, company code, tax departure country) cannot
live in the single `defaults` block of a tenant that sells in several countries. They go in a
`bySalesOrganization` table of the existing tenant configuration `s4BusinessPartnerCreation`,
next to `byDistributionChannel`.

## Shape

```json
{
  "defaults": { "...": "unchanged" },
  "bySalesOrganization": {
    "ORGA": {
      "CustomerCompany": { "CompanyCode": "CCA1" },
      "CustomerSalesArea": {
        "SalesOffice": "OFA1",
        "SupplyingPlant": "PLA1",
        "to_SalesAreaTax": [{ "DepartureCountry": "AA", "CustomerTaxCategory": "TAX1" }]
      }
    }
  },
  "byDistributionChannel": {
    "01": {
      "CustomerSalesArea": {
        "to_SalesAreaTax": [{ "CustomerTaxCategory": "TAX1", "CustomerTaxClassification": "1" }]
      }
    }
  }
}
```

Each row accepts the same sub-keys as `defaults`. The key is the deal's sales organization
(`salesArea.salesOrganization`), matched exactly as stored.

## Behavior

- Precedence, lowest to highest: `defaults` (or `personDefaults`), HubSpot-mapped values, sales
  organization overlay, distribution channel overlay. The document's SalesOrganization,
  DistributionChannel and Division always win in `to_CustomerSalesArea`.
- `CustomerCompany` of an overlay is MERGED into the company entry, keeping the mapped `CompanyCode`
  unless the overlay sets it.
- `to_SalesAreaTax` is merged by `CustomerTaxCategory` across `defaults`, mapped values and both
  overlays (later layer wins per field; categories present in only one layer are kept). The example
  above yields one entry with country and classification.
- A tenant with no table, or an empty one, does not use the feature: same payload as before, silent.
- A NON-empty table without a row for the deal's organization fails with a permanent error naming the
  organization. The integration validates; it never guesses a country.
- Applies to organization and person partners.
