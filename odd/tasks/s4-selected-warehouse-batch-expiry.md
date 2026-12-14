# S/4 selected-warehouse batch expiry on line items

Branch: `feat/s4-selected-warehouse-batch-expiry` (from `origin/main` at ed8c7de).
Worktree: `~/smartprojects/Smart-Connect-SAP-worktrees/s4-selected-warehouse-batch-expiry`.
Spec: `docs/superpowers/specs/2026-12-14-s4-selected-warehouse-batch-expiry.md`.

## Objective

When the advisor picks a warehouse on a line item, also write the batch expiry info of that
material at that (plant, storage location) to four line item properties, in the same event and
without ever breaking the price flow.

## Decisions

- Optional `batchExpiry` block inside the `s4SelectedWarehouseStock` config, strict `isActive: true`.
- Reuse the product-level expiry logic (`buildBatchIndex`, `classifyBatch`, `sortBatches`, product projection).
- A dedicated adapter does one stock read (with `Batch`) and one chunked `API_BATCH_SRV/Batch` read.
- Failure isolation: audit under `selectedWarehouseStock.batchExpiry`, price untouched.

## Tasks

Route: delegated direct, single writer; each task test-first.

- [x] B1 Domain: config normalizer (`batchExpiry`), batch lookup scoped to the selected warehouse, line item projection, constants. RED: new suite failed on a missing module. GREEN: `tests/unit/domain` 66 suites passed. Commit bbe9a57.
- [x] B2 Infrastructure: `S4SelectedWarehouseBatchAdapter` (one stock read per run, one chunked batch master read for the batch managed materials). Tests written before the code, but the RED run was not captured separately; GREEN: 5 tests passed. Commit 357d356.
- [x] B3 Use case `attachSelectedWarehouseBatchExpiry` (inside `attachSelectedWarehouseStock`), audit under `selectedWarehouseStock.batchExpiry`, composition wiring. RED: 5 of 8 new use case tests failed. GREEN: 8/8; composition test added (its RED was not captured separately). Commit 7f7b137.
- [x] B4 Docs closure and final verification. `tests/unit/{domain,application,composition,infrastructure}`: 257 suites passed, 1 failed (`sendMappedItemsToHubspot`, pre-existing on origin/main, environmental). This commit.

## Progress

- All tasks done. Known limits: the batch read does its own stock read (the stock value keeps its
  own unchanged read), so a deal with batch expiry on makes 2 stock reads + 1 chunked batch master
  read per run; if the stock property is not writable the whole selected-warehouse block (batches too)
  is skipped. Manual run against S/4 dev (VPN) and creating the four portal properties: pending, user.

## W1 Plant-qualified dropdown values

Independent of B1-B4: a revert of the W1 commit leaves the batch expiry feature working with bare
storage location values.

- [x] W1 Parse `PLANT-LOCATION` selected-warehouse values (legacy bare location still works), validate the plant against the deal's resolved plants, clear the owned properties and audit `warehousePlantMismatch` / `warehouseValueInvalid` without S/4 calls for invalid lines. RED: parser suite failed on a missing module; 8 of the new use case tests failed. GREEN: parser 9/9 (4 after the allowlist split), use case suites passing. Commit: see git log (`feat(s4): accept PLANT-LOCATION selected warehouse values and validate the plant`).

## W2 Per-plant allowlist of storage locations

Independent of B1-B4 (revert W2 first, then W1).

- [x] W2 `allowedWarehousesByPlant` normalizer + `isWarehouseAllowedForPlants`, `warehouseNotAllowed` audit code, clearing of the owned properties, no S/4 read for invalid lines. RED: allowlist domain suite failed on the missing export and 2 use case tests failed. GREEN: 36/36 in the touched suites. Commit: see git log (`feat(s4): restrict selected warehouses with a per-plant allowlist`).

## D1 Decouple batch expiry from the dropdown (TENTATIVE, NOT STARTED)

Pending a product decision: only built if the warehouse dropdown is dropped or if the expiry must
work without a selection. Likely high priority in that case, so reverting the dropdown (W1/W2) never
has to drag the expiry feature.

- [ ] D1 Move batch expiry into its own step with a warehouse scope resolver: use the line's selected
  warehouse when one exists; otherwise fall back to a per-plant mode (nearest-expiry batch with stock
  across the plant of the deal, or an explicit `batchExpiry.warehouses` list). Per-plant mode must run
  on the existing association and quantity events, not only on dropdown changes, and must not depend
  on the stock property being writable. Expected size: ~150 authored lines plus tests. Not started.
