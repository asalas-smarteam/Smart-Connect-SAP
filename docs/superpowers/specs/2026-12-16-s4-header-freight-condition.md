# S/4 header freight condition

## Purpose
Send a HubSpot deal's freight amount to S/4 as a header-level pricing condition on the sales quotation (`to_PricingElement` on A_SalesQuotation). Fully optional and per tenant.

## Config
Key `s4SalesDocument` (collection `Configurations`), property `value.freightCondition`:

```json
{ "conditionType": "FRGT", "dealField": "freight_amount", "currencyField": "deal_currency_code" }
```

- `conditionType` (required): S/4 pricing condition type.
- `dealField` (required): internal name of the HubSpot deal property holding the amount. It is read from the raw deal, not from the SAP-keyed mapped fields.
- `currencyField` (optional): deal property holding the currency code.

If `conditionType` or `dealField` is missing or blank, the block is ignored and the payload is exactly what it was before this feature.

## Behavior
- The header payload gets `to_PricingElement: [{ ConditionType, ConditionRateValue, ConditionCurrency }]`, with the amount as a string (Edm.Decimal).
- Currency: the `currencyField` deal property when set and non-empty, otherwise the mapped `TransactionCurrency` (the same currency item pricing uses).
- The condition is silently omitted (quotation still created) when the amount is empty, non-numeric, zero or negative, or when no currency can be resolved.
- Item-level pricing elements are unchanged. Field mappings cannot set the header `to_PricingElement`; it is a reserved key.

## Limits
- Plain numeric values only: "1234.50" or a number. Thousands separators ("1,234.50") are not parsed and the condition is omitted.
- One header condition per quotation.

## Activation (documentation only)
```js
db.Configurations.updateOne(
  { key: 's4SalesDocument' },
  { $set: { 'value.freightCondition': { conditionType: 'FRGT', dealField: 'freight_amount' } } }
)
```

## Rollback
```js
db.Configurations.updateOne({ key: 's4SalesDocument' }, { $unset: { 'value.freightCondition': '' } })
```
