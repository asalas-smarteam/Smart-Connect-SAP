# S/4 selected-warehouse batch expiry on line items

Extends the selected-warehouse stock feature (`2026-12-13-s4-selected-warehouse-stock.md`). When the
advisor picks a storage location on a deal line item, the integration also writes the batch expiry
information of the line's material AT THAT (plant, storage location) to four line item properties.
It runs in the same webhook event and inside the same use case as the stock value, and never fails
the price flow.

## Configuration

An optional `batchExpiry` block inside the `s4SelectedWarehouseStock` value. Opt-in: only
`isActive: true` enables it; absent or anything else means the feature is off and no extra S/4 call
is made. The block is only read when the stock config itself is active.

```json
{
  "key": "s4SelectedWarehouseStock",
  "value": {
    "isActive": true,
    "selectedWarehouseProperty": "selected_warehouse",
    "stockProperty": "selected_warehouse_stock",
    "plantBySalesOrganization": { "ORG1": "PLANT1" },
    "batchExpiry": {
      "isActive": true,
      "stockTypes": ["01"],
      "horizonDays": 90,
      "includeExpired": false,
      "properties": {
        "nextBatch": "lote_proximo_vencer",
        "nextExpiryDate": "fecha_vencimiento_proxima",
        "daysToExpiry": "dias_para_vencer",
        "batchDetail": "lotes_detalle"
      }
    }
  }
}
```

`stockTypes`, `horizonDays` and `includeExpired` follow the product-level batch expiry defaults
(`['01']`, 90, strict `true` to include expired batches in the detail). `properties` is optional and
every name falls back to the default shown above.

## Line item properties (create them by hand in the portal)

| Property (default name)     | Type   | Content |
| --------------------------- | ------ | ------- |
| `lote_proximo_vencer`       | string | Batch with the nearest FUTURE expiry among the batches with stock in the selected warehouse |
| `fecha_vencimiento_proxima` | date   | Its expiry date (`YYYY-MM-DD`, midnight UTC) |
| `dias_para_vencer`          | number | Calendar days until that date |
| `lotes_detalle`             | string (textarea) | One line per batch with stock in the selected warehouse, same format as the product-level detail |

No batches with stock in that warehouse (or the material is not batch managed, or every batch is
already expired): the four properties are written as `''` (HubSpot clears them), never `0`. A line
without a selected warehouse is skipped, same as the stock.

## Behavior

- Plant resolution and the storage location are the ones used for the stock value.
- Expiry logic is the product-level one (`buildBatchIndex`, `classifyBatch`, `sortBatches`,
  `summarizeBatches` semantics: "next" never picks an expired batch), with the warehouse scope narrowed
  to the line's (plants x storage location). The batch master join is Material + Batch; plant is not
  part of it.
- S/4 reads per invocation, never per line: one `A_MatlStkInAcctMod` read (one target per plant, all
  selected storage locations and materials) and one `API_BATCH_SRV/Batch` read, chunked by material
  (filtered to the materials that have batch stock). Nothing is called when no line has a selection.
- Properties are written together with the stock value through the same line item update.
  Properties that are not writable in the portal are skipped with an audit warning
  (`batchPropertyNotWritable`).
- Failure isolation: any error in the batch part is logged and recorded in the audit round under
  `selectedWarehouseStock.batchExpiry`; the stock value, the prices and the deal amount are written as
  usual and the line is left without batch information.
- B1 is not touched. The webhook classifier needs no change: the selected-warehouse property change
  already triggers the flow.
