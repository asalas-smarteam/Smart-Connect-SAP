# Per-mapping `excludeValues` (field mapping option)

## Objective
Let a single FieldMapping declare values that must never be emitted for its target property, applied BEFORE the row of a collection navigation is picked, so the next row is used instead. Opt-in per mapping through tenant data; no change for mappings without the option.

## Problem
A source path that crosses a collection (for example a business partner role list) resolves to the first row. When that row carries a value the HubSpot property does not accept, the whole record fails on create with `INVALID_OPTION`, although another row of the same collection has a valid value. A tenant-wide switch is not acceptable because it changes unrelated mappings.

## Scope
- `FieldMapping` schema: new optional `excludeValues` (array of strings, no default, so it stays absent unless set).
- `MappingSyncRepository.toMappingDto`: pass the option through (whitelist).
- `mappingValueResolver.service.js`: apply the exclusion in `walk` (array branch, before picking a row, both in legacy first-row mode and in scan mode) and to scalar results at the end of `resolveValueByPath`.
- Tests, spec doc, activation example (generic, no tenant names).

## Out of scope
- Global switches (`mappingFallback`), panel editing of the option, any tenant-specific code, deploy, Mongo or portal changes.

## Behavior contract
- Option absent, empty or invalid: behavior identical to today.
- Rows whose resolved leaf value (trimmed string compare, case-sensitive) is in `excludeValues` are removed before the row is picked; the first remaining row wins (priority ordering and blank-skipping still apply on the remaining rows).
- If every row is excluded, the mapping resolves to `null` (the property is omitted on create and update; an existing HubSpot value is never cleared).
- A scalar value in the list resolves to `null`.
- Other mappings in the same record are untouched.

## Tasks
- [x] T1 Resolver: exclude values before row pick (tests first). Commit cd7684f.
- [x] T2 Persistence: schema field + DTO pass-through (tests first). Commit 4a909e4.
- [x] T3 Docs: spec with activation example and this task file updated. Commit: see git log (docs commit).

## Acceptance criteria
- Role list `[UKM000, FLCU00]` with `excludeValues: ["UKM000"]` yields `FLCU00` in legacy and in scan mode.
- Role list `[UKM000]` yields `null`.
- Same data without the option yields `UKM000` (unchanged).
- Another mapping to a different target in the same record is unaffected.
- Targeted suites green; full domain/application/composition/infrastructure suites show only the known pre-existing failure (`sendMappedItemsToHubspot`).

## Delivery strategy
`ask-on-risk`, forecast well under 400 authored lines. Push, PR and deploy are the user's decisions.

## Progress
Created 2026-12-15. Route: delegated direct (one writer, 2+ non-trivial files). T1-T3 done 2026-12-15.

## Verification evidence
- RED before T1: 11 new resolver tests failed; GREEN after: resolver + mappingService suites 80/80.
- RED before T2: 3 new tests failed (schema path, stored values, DTO); GREEN after: 84/84 across the three touched suites.
- Full suites: domain 1336/1336, composition 35/35, infrastructure 1096/1096, application 1200 passed and 3 failed (known pre-existing `sendMappedItemsToHubspot`).

## Next step
Push, PR and deploy are the user's decisions; then activate the option through tenant data per the spec.
