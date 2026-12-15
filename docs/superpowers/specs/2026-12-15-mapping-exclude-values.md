# Per-mapping `excludeValues`

## Problem

A source path that crosses a collection (for example a business partner role
list) resolves to the first row. When that row carries a value the HubSpot
property does not accept, the whole record fails on create with
`INVALID_OPTION`, even though another row of the same collection has a valid
value. A tenant-wide switch is not acceptable because it would change unrelated
mappings.

## Behavior contract

New optional field on a `FieldMapping`: `excludeValues` (array of strings).

- Absent, empty, not an array, or empty after normalization: behavior is
  identical to today. Entries are coerced to trimmed, non-empty strings.
- Rows whose resolved leaf value is in the list (trimmed string compare,
  case-sensitive) are removed before the row is picked. The first remaining row
  wins; priority ordering and blank-skipping still apply to the remaining rows.
- If every row is excluded the mapping resolves to `null`, so the property is
  omitted. It is not converted to an empty string.
- A scalar (non-collection) value that is in the list also resolves to `null`.
- The option applies to that mapping only; other mappings over the same record
  are untouched.

## Where it applies

`src/application/services/mappingValueResolver.service.js`: `walk` (array
branch, in both legacy first-row mode and scan mode) and the end of
`resolveValueByPath`. `buildMappedProperties` passes the normalized set per
mapping. `MappingSyncRepository.toMappingDto` whitelists the field so it
reaches the resolver; the schema declares it with `default: undefined` so it
stays absent unless set.

## Why before the row pick

A post-pick value map would receive the already chosen (invalid) row and lose
the valid one. Filtering first lets the next row be used.

## Limits

- It does not clear existing HubSpot values: a `null` result omits the property.
- On update, only fields listed in `hubspotUpdateFields` are sent.
- Not editable from the panel; it is set through tenant data.

## Activation example

```js
db.FieldMappings.updateOne(
  {
    sourceField: "to_BusinessPartnerRole.BusinessPartnerRole",
    targetField: "<property>",
    objectType: "company",
  },
  { $set: { excludeValues: ["<value>"] } }
)

// Read back
db.FieldMappings.find(
  { sourceField: "to_BusinessPartnerRole.BusinessPartnerRole", objectType: "company" },
  { targetField: 1, excludeValues: 1 }
)
```
