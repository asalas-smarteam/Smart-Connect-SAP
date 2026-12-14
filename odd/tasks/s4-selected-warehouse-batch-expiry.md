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

- [x] B1 Domain: config normalizer (`batchExpiry`), batch lookup scoped to the selected warehouse, line item projection, constants. RED: new suite failed on a missing module. GREEN: `tests/unit/domain` 66 suites passed. Commit: see B1 below.
- [ ] B2 Infrastructure: `S4SelectedWarehouseBatchAdapter` (one stock read per run, one chunked batch master read).
- [ ] B3 Use case + composition wiring + audit + tests.
- [ ] B4 Docs closure and final verification.

## Progress

- B1 done.
