# S/4 selected-warehouse stock on line items

Branch: `feat/s4-selected-warehouse-stock` (from `main` at 3705e9f). Worktree: `~/smartprojects/Smart-Connect-SAP-worktrees/s4-selected-warehouse-stock`.

## Objective

On an S/4 tenant, when the advisor picks a warehouse on a deal line item, write the stock of that
single warehouse into ONE line item property, instead of one property per warehouse.

## Why

A tenant's advisors need to see the stock of the warehouse they are selling from. The existing
per-warehouse properties (PR #134) are not usable at that scale. A B1 tenant asked for nearly the same
behavior; B1 and S/4 stay separate implementations that share only the config contract.

## Decisions (2026-12-09)

- Separate per ERP flavor: nothing in the B1 path is touched.
- The sales organization of the deal resolves the plant. Default mapping is identity (same code),
  overridable by a configurable map `salesOrganization -> plant(s)`. Verified on S/4 dev: all 10 plants
  with stock are also sales organizations.
- The warehouse is the storage location within that plant. Batch level is out of scope.
- Config is opt-in: `isActive` true/false inside `value`, like the B1 counterpart. When false (or the
  tenant is not on the S/4 plant/storage-location strategy), behavior is unchanged and no S/4 call is made.
- The selected-warehouse line item property name and the target stock property name are config values.

## Open questions

- Gap 1 (webhook did not forward the selected warehouse): CLOSED by T6.
- Gap 2 (webhook trigger): CLOSED by T7 in code. Remaining, outside the repo: a
  `line_item.propertyChange` subscription for the selected-warehouse property on the HubSpot app
  (subscriptions live in the app) must be added for HubSpot to send those events.
- Dropdown options: one option per storage location code of the plant, maintained in the portal.

## Config (key `s4SelectedWarehouseStock`, `Configurations.value`)

```json
{ "isActive": false,
  "selectedWarehouseProperty": "selected_warehouse",
  "stockProperty": "selected_warehouse_stock",
  "plantBySalesOrganization": { "ORG1": "PLANT1", "ORG2": ["PLANT2", "PLANT3"] } }
```

Details: `docs/superpowers/specs/2026-12-13-s4-selected-warehouse-stock.md`.

## Tasks

Route: all inline by the single bounded writer (delegated direct); each task test-first.

- [x] T1 Config repository + normalizer. RED: suites failed on missing modules. Commit f4f754e.
- [x] T2 Resolver `S4SelectedWarehouseStockAdapter` (reuses `S4StockResolver`, one fetch, one target per plant). RED: missing module. Commit c3124df.
- [x] T3 Use case `attachSelectedWarehouseStock` in `SyncS4LineItemPricesByPriceList` + composition wiring. RED: 9 of 12 failed, composition wiring test failed without the wiring. Commit 54cd797.
- [x] T4 Unit + composition tests (included in the T1-T3 commits). Manual run against S/4 dev (VPN): pending, user.
- [x] T5 Docs / config example (this file + the spec doc).
- [x] T6 Webhook forwards the selected warehouse: when `s4SelectedWarehouseStock` is active the service calls `readLineItems({ extraProperties: [selectedWarehouseProperty] })` and passes `properties` per line; otherwise reads and payload are unchanged. RED: 2 of 3 new tests failed. Commit 30fdf65.
- [x] T7 `classifyEvent` also accepts `line_item.propertyChange` for the configured selected-warehouse property (CRM_UI only, only when the config is active; config read only for non-quantity CRM_UI property changes, failed read = off). RED: 1 of 6 new tests failed. Commit: see git log (`feat(s4): trigger the price flow on a selected warehouse change`).

## Progress

- Implemented T1-T5 on this branch. Selected warehouse is read from `lineItem.properties[prop]`
  (fallback `lineItem[prop]`) in the use case; wiring it from HubSpot is the webhook gap above.
- Stock rules mirror the product-level stock: special stock discarded, batches summed, only
  unrestricted-use type `01`; `excludedWarehouses` is NOT applied (the advisor chose it explicitly).
- Next: webhook change (separate task) and the manual S/4 dev run.
