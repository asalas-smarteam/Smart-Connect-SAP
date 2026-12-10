# s4-bp-channel-defaults

Branch: `feat/s4-bp-channel-defaults` (from `origin/main` 3705e9f). Worktree: `~/smartprojects/Smart-Connect-SAP-worktrees/s4-bp-channel-defaults`.
Status: created 2026-12-10. No code yet.

## Objective

When the S/4 integration creates a new business partner (BP), four values must be derived from the
deal's distribution channel instead of being fixed or typed by hand. The advisor cannot edit them.

| Channel | BusinessPartnerGrouping | ReconciliationAccount | CustomerAccountAssignmentGroup | Tax classification |
|---|---|---|---|---|
| 01 (local) | ZC01 | 12100001 | 01 | 1 |
| 02 (export) | ZC02 | 12100002 | 02 | 0 |
| 03 (intercompany) | ZC03 | 12100003 | 01 | 1 |

Source: client test workbook, rows CLI-28, CLI-29, CLI-30 (verified 2026-12-10). The channel is already
available in the payload builder as `salesArea.distributionChannel`.

## Problem

Today grouping `ZC01` and the sales-area defaults are one fixed config for every channel; the
reconciliation account is typed by hand on the HubSpot company. Only channel 01 works.

## Scope

In: a per-channel table in the existing `s4BusinessPartnerCreation` tenant config, read by the config
repository and applied by the S/4 BP payload builder. Config wins over HubSpot-mapped values.

Out (second round, each needs a decision): tax number type (31/46/44), PERNR by company code, exempt
customers (free zone) as a second source of tax class 0, sales office / departure country by company code,
extending an existing BP to another company code, the second channel field in HubSpot.

## Constraints

- Integration is transport: never modify or trim client data; unknown channel keeps today's behavior
  (defaults only) and logs a warning.
- `defaults.CustomerCompany` today REPLACES the whole `to_CustomerCompany` and drops the mapped
  `CompanyCode`. The channel overlay must MERGE into it, never replace it.
- Read-only against SAP and Mongo. The Mongo config change is handed to the user as text, never applied.
- No tenant or client names in commits, PR text or code comments (use "a tenant"). Conventional commits,
  no AI attribution. PR targets `main`.
- Do not touch the B1 code paths or the code of other tenants.

## Tasks

- [x] T1 Config repository: read and normalize `byDistributionChannel` (per channel, same sub-keys as
  `defaults`); absent or malformed means empty. Test first.
- [x] T2 Payload builder: apply the overlay for the deal's channel over `defaults` (grouping,
  reconciliation account merged into the mapped company-code entry, assignment group). Unknown
  channel: no overlay + warning. Test first.
- [ ] T3 (BLOCKED, see Progress) Tax classification: find (read-only GET on the S/4 dev metadata, plus how BP 114221 got
  `MWST`/`1`) the nested entity for the sales-area tax and add it to the overlay. If deep insert does not
  support it, stop and report; do not invent a workaround.
- [x] T4 Docs and handoff: document the config shape and write the exact Mongo `$set` text for the user
  (not applied) in the final report.

## Route declaration

Delegated direct: one bounded writer for T1-T4 (4+ non-trivial files incl. tests; mapping already done
by the parent). Parent verifies by re-running the focused tests.

## Authorized scope

Allowed edit surfaces: `src/domain/business-partners/s4-business-partner-payload.service.js`,
`src/infrastructure/config/S4SalesDocumentConfigRepository.js`,
`tests/unit/domain/s4BusinessPartnerPayload.test.js`,
`tests/unit/infrastructure/s4SalesDocumentConfigRepository.test.js`, `odd/tasks/s4-bp-channel-defaults.md`.
Add a short config note under `docs/superpowers/specs/` only if one is needed for T4.

## Acceptance criteria

- With channel 01/02/03 the BP payload carries that row's four values; channel not in the table keeps
  today's payload.
- The mapped `CompanyCode` survives the merge.
- Existing tests stay green; new tests were observed RED before GREEN.

## Checks

`NODE_OPTIONS=--experimental-vm-modules npx jest tests/unit/domain/s4BusinessPartnerPayload.test.js tests/unit/infrastructure/s4SalesDocumentConfigRepository.test.js tests/unit/application/s4DocumentBusinessPartnerResolver.test.js`, then the full `npm test`.

## Delivery

Forecast about 150-250 authored changed lines: one PR, no chain. Strategy: `ask-on-risk` (default).

## Progress

2026-12-10: tasks created, worktree and CodeGraph index ready.
- T1 done, commit 542e1e5: RED (6 failing) then GREEN (12/12) in s4SalesDocumentConfigRepository.test.js.
- T2 done, commit 21ddff9: RED (9 failing) then GREEN (36/36) in s4BusinessPartnerPayload.test.js; mapped
  CompanyCode survives the merge (tested). Unknown channel warns only when the tenant has a non-empty table.
- T3 BLOCKED: the S/4 dev host did not resolve from this machine (no DNS, VPN down), so `$metadata` of
  `/API_BUSINESS_PARTNER` could not be read and nothing was verified. Tax class left out of the overlay.
  Retry with the VPN up: check whether `A_CustomerSalesAreaType` has a `to_SalesAreaTax` navigation property.
- T4 done: config note in `docs/superpowers/specs/2026-12-10-s4-bp-channel-defaults.md`; Mongo text handed over
  in the writer report (not applied).
Next step: parent review; resolve T3 with the VPN up (tax class 1/0/1).
