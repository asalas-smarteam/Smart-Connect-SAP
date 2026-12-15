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
- The webhook also triggers on a `line_item.propertyChange` of `selectedWarehouseProperty` (only
  from the CRM UI, so the integration's own writes never loop), but only while this config is
  active; otherwise that property is ignored. HubSpot only sends those events if the app has a
  `line_item.propertyChange` subscription for the property (configured in the app, not here).
- The dropdown options (storage location codes of the plant) are maintained in the portal.

## Plant-qualified dropdown values (W1)

The selected-warehouse property value may be `PLANT-LOCATION` (for example `PLNT-0108`): plant and
storage location joined by the FIRST hyphen (location codes never contain a hyphen). A bare value
without a hyphen (legacy) keeps working: the plant then comes from the sales organization as before.

- Parsing is a pure helper (`parseSelectedWarehouseValue`): plant uppercased, location trimmed. An
  empty or malformed value (`-0108`, `PLNT-`) is skipped with the audit warning `warehouseValueInvalid`
  and the line is left untouched.
- Plant resolution is unchanged (sales organization -> `plantBySalesOrganization`, default identity).
  When the value carries a plant it MUST be one of the deal's resolved plants. Otherwise it is a
  mismatch: S/4 is not read for that line, the stock property (and the batch properties when
  `batchExpiry` is active) are cleared with `''`, and the audit gets `warehousePlantMismatch` with the
  line id, value, plant and location. The price flow is never affected.
- S/4 reads are grouped as before and invalid lines add no material or location to them.

## Per-plant allowlist of storage locations (W2)

Optional `allowedWarehousesByPlant` in the `s4SelectedWarehouseStock` value:
`{ "PLANT": ["0108", "D800"] }`. Only the listed storage locations are valid for a plant listed
there; a plant that is NOT in the map is unrestricted (all its locations are valid). Plant keys are
uppercased, locations trimmed and deduplicated, malformed entries are ignored, and an absent or empty
map means no restriction (the key is omitted from the normalized config).

A line whose location is not allowed for its plant (value plant, or the deal's resolved plants for a
legacy bare value) is treated like a plant mismatch: no S/4 read for it, the owned properties are
cleared with `''`, and the audit gets `warehouseNotAllowed` (line id, value, plant, location).
