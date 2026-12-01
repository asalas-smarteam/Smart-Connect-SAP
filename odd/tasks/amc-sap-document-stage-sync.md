# Feature: amc-sap-document-stage-sync

Status: PLAN ONLY (2026-11-30). No code written. No task is authorized yet: the user authorizes each task one by one.
Mirror: Engram topic `odd/amc-sap-document-stage-sync/tasks` (project smart-connect-sap).

## Objective

For the AMC tenant, move the HubSpot deal to a stage and write the SAP document number when SAP produces a purchase request, a delivery, an invoice or a credit note (cancellation) from an order the integration created. Direction is SAP -> HubSpot ("path A", confirmed by the client in the 2026-11-30 demo).

## Problem

The existing mechanism (`src/infrastructure/hubspot/handlers/invoice.handler.js`, used by Distelsa) cannot serve AMC as is:

1. Lineage: it only accepts invoice lines with `BaseType 17` (order). AMC chain is Quotation(23) -> Order(17) -> Delivery(base 17) -> Invoice(base 15 = delivery); credit notes have base 13 (invoice). AMC invoices would be skipped as `no_order_base_entry`.
2. Stage: `updateDealStage` holds ONE stage id; AMC needs one stage per document and stage ids are per pipeline (Venta de maquinaria, Post Venta).
3. Number: the handler only moves the stage. The client wants the document number in HubSpot too.
4. Storage: `SapDocumentLink.documentType` enum allows quotation, order, inventoryTransferRequest, purchaseQuotation only.

## Client facts (demo 2026-11-30, Dixon)

- Four stages that change on their own: purchase request, delivery, invoice, anulacion (credit note).
- Triggers: purchase request created in SAP when the order has no stock; delivery created BY HAND by the warehouse (order closes with a target document); invoice = delivery closed with the invoice as target document; anulacion = credit note.
- Each stage returns its document number to the deal (4 new deal properties). Nothing else changes.
- Release stage by stage, notify in the AMC WhatsApp group from Wed 2026-12-02 16:00; client tests Wed afternoon and confirms Thursday.

## Constraints

- Integration is transport only: no data modification (Alejandro 2026-11-09).
- Do not break Distelsa's active invoice sync (golden path stays identical; new behavior is opt-in by config).
- No commits and no code without explicit authorization per task (project rule). Tests first when a runnable deterministic test exists.
- SAP access is read-only for discovery. The demo DB has no deliveries/invoices after 2026-10-15, so testing needs someone to create them in SAP.
- Webhook/sync schedules follow the task schedule rules (Mon-Fri windows).

## Tasks

- [x] T0 DONE 2026-11-30 (findings below; one client question still open). Discovery (read-only SAP + one question to the client). Confirm: how a purchase request (OPRQ) links to the order; delivery -> order base type and fields; credit note base chain; what "anulacion" means (credit note vs `Cancelled = tYES` on the original document). Output: a short findings note. Route: delegated read-only explorer (SAP scripts in scratchpad).
- [x] T1 DONE 2026-11-30, commit c142385 on branch feat/amc-document-stage-sync (worktree ~/smartprojects/Smart-Connect-SAP-worktrees/amc-document-stage-sync, not pushed). New files only: src/domain/document-lineage/document-lineage.service.js (`resolveOrderDocEntries`, `isCancellationDocument`) + tests/unit/domain/documentLineage.test.js (39 tests; invoice handler suite still 14/14). Delegated writer, TDD RED then GREEN. Lineage resolver. Given a SAP document (delivery, invoice, credit note), walk base documents back to the order DocEntry and resolve the `SapDocumentLink` / deal. Keep `extractOrderBaseEntries` behavior for Distelsa unchanged. Tests first.
- [x] T2 DONE 2026-11-30, commit eefc5d0 (same branch, not pushed; 6 new files, 38 new tests, existing suites green). Option A chosen: stage order read from HubSpot `displayOrder`, cached per pipeline. API: `getDocumentStageSyncConfig` (key `documentStageSync`), `resolveTargetStage` + `STAGE_REASONS` (src/domain/document-stage/), `getDealPipelineAndStage` / `getPipelineStageOrder` (src/infrastructure/hubspot/dealStageInfo.client.js). Legacy `updateDealStage` fallback applies only to `invoice` and only while no `documentStageSync` document exists (Distelsa regression test included); credit note skips the forward-only guard. Not wired into handlers yet (T4). Per-document stage config. New tenant config: stage id per document type and per pipeline, with the current `updateDealStage` as fallback so Distelsa is untouched. Never move backwards except for cancellation.
- [x] T3 DONE 2026-11-30, commit 7f738d7 (same branch, not pushed). `documentStageSync` documents now carry `numberProperty`; `buildDealUpdateProperties({ documentType, sapDocNum, stageDecision, config })` in src/domain/document-stage/document-update.service.js returns `{ properties, wrote, reason }`: dealstage only when the resolver says move, number (as string DocNum) whenever the document is enabled and numberProperty is set, regardless of stage decision (idempotent); never for legacy source; guard against numberProperty === 'dealstage'; numeric-only DocNum. Repeated documents: last value wins (OPEN: ask Dixon if partial deliveries need a list). To confirm in T4: alphanumeric DocNums are not accepted. Document number write-back. Write the document number to a configurable deal property per document type. HubSpot properties are created in the portal by the user/Juan (4 properties).
- [x] T4a DONE 2026-11-30, commit 3c9981f (same branch, not pushed; 4 new files, +727 lines, 23 new tests). `ProcessSapDocumentStage` use case (src/application/use-cases/) + `createDocumentStageHandler` (src/infrastructure/hubspot/handlers/documentStage.handler.js): cancellation docs skipped (`cancellation_document`), lineage via T1, order link -> deal(s), pipeline/stage read, T2 decision, T3 payload, one updateDeal per deal; failure keeps `movedDealIds`. SAP document reader is an injected port (T4b). Not wired anywhere yet. Pre-existing failures verified identical on clean origin/main: sendMappedItemsToHubspot, lineItemPriceWebhook.service, serviceLayerService (5 tests); replicateDefaultSapFilters is flaky under the full run.
- [x] T4b DONE 2026-11-30, commits 86e71da (delivery support: `delivery: ['DocumentLines']` in serviceLayerUrlBuilder, default filters seed UpdateDate/UpdateTime, default mappings copied from invoice) and 11089da (SapDocumentReader, handler factory `createFetchSapDocument`, dispatch with optional `documentStageGate` + `handlers.documentStage` in SendMappedItemsToHubspot, composition wiring). 8 existing files edited, all additive; Distelsa invoice suites unchanged and green (24/24); full unit run = same 3 failing suites / 5 tests as clean origin/main (294 suites pass). Decision: if `documentStageGate` throws (e.g. Mongo down) the run fails instead of silently falling back to the legacy invoice handler. NOT verified against real SAP: that UpdateDate/UpdateTime filters and the copied invoice mapping fields are valid on DeliveryNotes; that AMC's integration mode is SERVICE_LAYER; that the scheduler passes the ClientConfig with integrationModeId populated. Original scope text: Wire the handler: objectType -> SAP entity (DeliveryNotes, Invoices; select DocumentLines, no $expand), register the handler in hubspot-sync.composition.js only for tenants with `documentStageSync`, real `fetchSapDocument` reader. Touches existing files; Distelsa path must stay identical.
- [~] T4c PARTIAL 2026-12-01: the `documentStageSync` Configuration was inserted by the user in `sap_integration_amc` (id 6b0ee71ece14346c278b8b8d) and verified read-only: delivery and invoice enabled, creditNote and purchaseRequest disabled (isRequired false), stage ids for both pipelines, number properties sap_nro_entrega / sap_nro_factura / sap_nro_nota_credito / sap_nro_solicitud_compra. PENDING: after deploy, create the delivery and invoice ClientConfigs (INCREMENTAL, inactive, SERVICE_LAYER mode, same credential as the existing deal config), activate them, and run a real test with a delivery and an invoice created in SAP on orders 8808-8810 (check WebhookEvents/SyncLogs, deal stage and number properties; watch for `current_stage_unknown_order` if the token lacks pipeline read access). Decision 2026-12-01: test on the deployed environment, not local, because the test depends on the client creating documents in SAP.
- [ ] T4 (parent) Delivery + invoice sync for AMC (two ClientConfigs, objectTypes delivery and invoice; schedule). Release 1 for the client.
- [ ] T5 Credit note sync (release 2).
- [ ] T6 Purchase request sync (release 3; depends on T0 result).
- [ ] T7 Cancellation behavior (depends on the T0 answer and the client decision; may become a separate feature).
- [ ] T8 Loop and ordering review: confirm no HubSpot workflow of ours re-triggers when SAP moves a deal (the order workflow triggers on stage "Envio de OV"); define behavior for out-of-order events.

## T0 findings (SAP read-only, AMC demo DB SBO_DEMO_DGT_AMC261015, 2026-11-30)

- Purchase request -> order: certain. `PurchaseRequests.DocumentLines[].BaseType = 17` and `BaseEntry` = order DocEntry (e.g. PR 14645 -> order DocEntry 32027 / DocNum 8803). 15 of the last 100 PRs have base 17, none mixed; manual PRs have BaseType -1. Reverse link on the order line: `POTargetNum` / `POTargetEntry`.
- Delivery: base 17 in 86 of the last 100; 9 have base 13 (delivery created from an invoice) and 5 base 15 (cancellation documents).
- Invoice: base 15 (delivery) in 92 of 100; 4 base 17 (direct from order); 4 base 13 (cancellations).
- Credit note: base 13 (invoice) in 83 of 100; 15 have base -1; 1 has base 14. Full chain example: quotation 30379 -> order 32031 (8804) -> delivery 14678 -> invoice 20389 -> credit note 2293.
- Cancellation has TWO shapes: (a) original document gets `Cancelled = tYES`, `CancelStatus = csYes`, `DocumentStatus = bost_Close`; for deliveries, invoices and credit notes SAP also creates a new document with `CancelStatus = csCancellation` (delivery cancellation has base 15 -> original delivery; invoice cancellation has base 13 -> original invoice); orders and PRs are only marked `tYES` with no new document. (b) A credit note is a separate commercial document (base 13, `csNo`), not the same thing as an invoice cancellation.
- Orders created by the integration (8808 DocEntry 32073, 8809 DocEntry 32079, 8810 DocEntry 32080): all open, no PR/delivery/invoice yet; latest documents of each type in the demo DB are from 2026-10-15 (credit notes 2026-11-04), so tests need documents created in SAP.
- Quirk: this Service Layer rejects `$expand=DocumentLines`; use `$select=...,DocumentLines`.
- Not certain: what the client means by "anulacion" (credit note or invoice cancellation) and whether manual warehouse deliveries use the same base type.

Recommendation for T1: walk up `DocumentLines[].BaseType/BaseEntry` to base 17 (max 4 hops: credit note 13 -> invoice 15 or 17 -> delivery 17; PR 17), then find the order `SapDocumentLink` by `sapDocEntry`. Treat `CancelStatus = csCancellation` documents as a separate cancellation event, not a normal trigger, resolving their origin through base 15 (delivery) or 13 (invoice). Tolerate lines with BaseType -1 (no order: skip).

## Decisions 2026-11-30 (user)

- Scope: Venta de maquinaria (pipeline `default`) is OUT of this sync. It has no purchase-request/delivery/invoice stages (its stages: Prospeccion, Presentacion de Propuesta, Negociacion, Facturacion, Entrega de Equipo, Cierre perdido, with skip-restriction rules) and its order is the reverse of SAP's. Revisit later (add the new stages there, or map to existing ones).
- Pipelines and stage ids in scope (ids taken from the user's HubSpot screenshots; pipeline ids from WebhookEvents payloads):
  - TEST_TI, pipeline `957642587`: solicitud de compra 1479993667, entrega 1479993668, factura 1479993669, despacho 1479993670 (not used), anulacion 1479993671.
  - Post Venta, pipeline `t_3d010e1973fa3ce79ad7bd4bd72b6657`: solicitud de compra 1418991942, entrega 1418991943, factura 1418991944, despacho 1418991945 (not used), anulacion 1418991946.
- "Despacho" (99%) is a stage the client did not mention in the meeting; no SAP trigger known, left out.
- Still needed from the user: the 4 deal property internal names for the document numbers.
- Risk to test: pipeline "restrict skipping" rules may or may not apply to API stage moves.

## Open decisions

- Meaning of "anulacion" (credit note vs cancelled document). Ask Dixon through the WhatsApp group.
- Whether SapDocumentLink stores deliveries/invoices/credit notes or only the order link is used as the anchor.
- Purchase request lineage: RESOLVED by T0 (BaseType 17 / BaseEntry).
- Related, outside this feature: remove the two TEMP `docdate` lines from the AMC workflows; deal comments property (254 chars) for the order; `sap_docnum` is overwritten by each document.

## Verification plan

Per task: unit tests for the resolver and config fallback; a Distelsa regression test (invoice with BaseType 17 behaves exactly as before); final proof with a real AMC deal once a delivery/invoice exists in SAP.

## Progress / next step

Plan created 2026-11-30. T0 done the same day. T1, T2, T3, T4a and T4b done the same day (commits c142385, eefc5d0, 7f738d7, 3c9981f, 86e71da, 11089da, not pushed; 27 files, +2436/-4 vs origin/main). Next: T4c (AMC Mongo config for the user to paste + real SAP test). The 4 deal properties (text, deals) were created by the user: sap_nro_solicitud_compra, sap_nro_entrega, sap_nro_factura, sap_nro_nota_credito. Next: T4b (wiring, touches existing files) after the user authorizes it; ask Dixon which "anulacion" he means and whether partial deliveries need a list.
