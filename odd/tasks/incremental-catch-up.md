# Incremental catch-up for document stage sync

## Objective
Document tasks (delivery, invoice, credit note) with INCREMENTAL mode must not lose SAP documents created while the task was not running (outside the 07:00-17:00 window, weekends, skipped or failed runs).

## Problem
The dynamic filters are `UpdateDate ge <today 00:00>` and `UpdateTime ge <now - intervalMinutes>`. A document updated outside that rolling window is never fetched. Evidence: AMC deal 68976093451 had an invoice created after 17:00 CR; later runs returned 0 records and the deal never moved to Factura.
Also the two filters are ANDed independently, so across midnight a document updated at 07:10 the next day fails `UpdateTime ge '17:00:00'`.

## Scope
- `buildSapFetchOptions` computes a `dynamicSince` lower bound from `config.lastRun` (last successful run) minus a 30 minute minimum overlap, never later than `now - interval`, never older than a max lookback (7 days). No valid lastRun -> current behavior.
- Only for INCREMENTAL configs that have dynamic filters with dynamicType `date` and `time` (the document tasks). Other incrementals (company, contact, product) are unchanged.
- Service Layer URL builder: when `dynamicSince` is present and both date and time dynamic filters exist, emit `(UpdateDate gt D or (UpdateDate eq D and UpdateTime ge 'T'))` instead of the two independent conditions.
- Out of scope: S/4 builder, FULL mode, other object types, timezone handling (keep container local clock as today).

## Tasks
- [x] T1 Options service: `dynamicSince` + tests (RED first)
- [x] T2 URL builder: combined date/time condition + tests (RED first)
- [x] T3 Full unit suite green, work-unit commit
- [ ] T4 PR to main, deploy, verify on AMC (deal 68976093451 should move after deploy without touching the invoice)

## Acceptance
- Run at 07:00 after lastRun 16:55 the previous day fetches documents updated in between.
- Window cap and overlap covered by tests; lastRun null keeps the old URL byte for byte.

## Progress
Created 2026-12-03. Branch fix/incremental-catch-up from origin/main 9cd2736.

## Evidence (T1-T3)
Route: delegated writer (2+ non-trivial files). RED observed (6 new tests failing), then GREEN: 16/16 new tests pass.
Full suite: 4 suites / 9 tests fail identically on clean origin/main (internalTenant, sendMappedItemsToHubspot, lineItemPriceWebhook.service, serviceLayerService); no new failures.
Commit: see `git log` for the "incremental catch-up" work-unit commit.
Note: the cap `now - interval` can never bind (lastRun <= now implies lastRun - interval <= now - interval); kept as a guard.
