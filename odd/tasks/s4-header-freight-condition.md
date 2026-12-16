# s4-header-freight-condition

## Objective
Optional per-tenant `freightCondition` block in the `s4SalesDocument` config so the HubSpot deal's freight amount is sent to S/4 as a header-level pricing condition (`to_PricingElement` on the A_SalesQuotation header).

Shape: `freightCondition: { conditionType, dealField, currencyField? }`.

## Scope
- Config repository normalization.
- Builder emits the header condition; use case passes the raw deal.
- Short spec doc with activation/rollback examples (documentation only).

## Constraints
- Absent/invalid config: payload identical to today (no key emitted).
- Mappings still cannot inject `to_PricingElement`; item pricing unchanged.
- Generic naming only; no tenant-specific logic.
- Route: delegated writer (single), tests first.

## Tasks
- [x] T1 Config repository normalizes `freightCondition`
- [x] T2 Builder + use case wiring
- [x] T3 Docs

## Acceptance criteria
- Valid config + positive numeric deal value + resolvable currency => header `to_PricingElement: [{ConditionType, ConditionRateValue, ConditionCurrency}]`.
- Omitted (no error) for empty/zero/negative/non-numeric value or unresolved currency.
- Currency: `currencyField` deal property, else mapped `TransactionCurrency`.

## Verification
- Targeted suites, then full unit suites for domain, composition, infrastructure, application.
- Known failure on base: 3 tests in the sendMappedItemsToHubspot suite.

## Evidence
- T1: 0456166. RED 8 failed (config 2, builder 6 pending impl); GREEN after impl; infrastructure suite 1102 passed.
- T2: 4bf6a89. RED/GREEN as above; builder suite 42 passed; use case wiring asserted in processQuotationFlows.
- Full unit suites: domain 1354 passed, composition 35 passed, infrastructure 1102 passed, application 1174 passed + 3 known failures (sendMappedItemsToHubspot).
- T3: spec doc docs/superpowers/specs/2026-12-16-s4-header-freight-condition.md (commit recorded in git log).
- Design: raw deal read via the builder's new optional `deal` arg; collection is a plain array like items and to_Partner (expandS4ODataKeys/adapter handle OData wrapping).
