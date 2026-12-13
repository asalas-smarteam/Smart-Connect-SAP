# S/4 business partner: optional uppercase organization name

Some S/4 landscapes expect organization names in uppercase. A new top-level key of the existing tenant
configuration `s4BusinessPartnerCreation` turns this on per tenant.

## Shape

```json
{
  "defaults": { "...": "unchanged" },
  "uppercaseOrganizationName": true
}
```

## Behavior

- Only a literal boolean `true` enables it. Absent, `false`, `"true"`, `1` or any other value keeps
  today's payload (the repository normalizes them to `false`).
- When enabled, and the partner category is `organization`, the final `OrganizationBPName1` is
  uppercased with `String.prototype.toUpperCase()`, so accents survive
  ("Distribuidora Ñandú S.A." becomes "DISTRIBUIDORA ÑANDÚ S.A."). This applies whether the name came
  from the mapping or from the `BusinessPartnerFullName` fallback.
- Nothing else changes: `OrganizationBPName2-4`, person names (`FirstName`, `LastName`), search terms
  and every other field are sent as mapped.
- A missing or empty name still fails with the existing "company name is required" error; it is never
  invented.
- Tenants without the key get the same payload as before. B1 tenants never reach this code.
