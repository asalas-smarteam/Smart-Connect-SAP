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
