# S/4 selected-warehouse stock on line items

On an S/4 tenant, when the advisor picks a storage location (warehouse) on a deal line item, the
stock of THAT storage location for the line's material is written into ONE line item property.
It runs inside the S/4 line item price flow (`SyncS4LineItemPricesByPriceList`) and never fails it.

## Configuration

Tenant `Configurations` document, key `s4SelectedWarehouseStock`. Opt-in: without the document, or
with `isActive` anything other than the boolean `true`, behavior is unchanged and no S/4 call is made.

```json
{
  "key": "s4SelectedWarehouseStock",
  "value": {
    "isActive": false,
    "selectedWarehouseProperty": "selected_warehouse",
    "stockProperty": "selected_warehouse_stock",
    "plantBySalesOrganization": { "ORG1": "PLANT1", "ORG2": ["PLANT2", "PLANT3"] }
  }
}
```

- `selectedWarehouseProperty`: line item property (internal name) holding the chosen storage
  location CODE (for example `0001`). The code is used as is; internal values are never changed.
- `stockProperty`: line item property that receives the stock (number). It must exist and be
  writable in the portal; otherwise the feature is skipped with a warning (HubSpot rejects the
  whole batch when a property does not exist).
- `plantBySalesOrganization` (optional): sales organization -> plant (string) or plants (array,
  stock is summed). A sales organization not in the map uses itself as the plant (identity).
- An active config missing either property name is treated as off.

## Behavior

- Plant = the deal's sales organization (`sales_organization` deal property) or its mapped plant.
- One S/4 read per invocation (one target per plant) covers every selected storage location and
  material of the deal's lines, using `S4StockResolver`.
- Same rules as the product-level per-warehouse stock: special stock (consignment, subcontracting)
  is discarded, batches are summed, and only unrestricted-use stock (type `01`) counts.
- Line without a selected warehouse: skipped silently. Stock 0: written as 0.
- Any error (config, S/4 read, property not writable) is logged and recorded in the audit round
  as `selectedWarehouseStock`; the prices are written as usual.
- B1 is not touched.

## Requirements outside this code path

- The S/4 webhook service requests `selectedWarehouseProperty` from HubSpot and passes the line
  `properties` to the use case only when this config is active (otherwise reads are unchanged).
- The webhook only triggers on association changes and `quantity` property changes
  (`classifyEvent`), so changing the warehouse alone does not recalculate until the stock is
  next refreshed by one of those events. Triggering on the warehouse property needs code plus a
  `line_item.propertyChange` subscription for it on the HubSpot app.
- The dropdown options (storage location codes of the plant) are maintained in the portal.
