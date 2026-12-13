# s4-bp-name-uppercase

Branch: `feat/s4-bp-name-uppercase` (from `origin/main` 49937ba). Worktree:
`~/smartprojects/Smart-Connect-SAP-worktrees/s4-bp-name-uppercase`.
Status: implemented 2026-12-12, one work-unit commit, not pushed.

## Objective

Let a tenant have the S/4 business partner CREATE payload send the organization name in uppercase,
driven by configuration.

## Problem

S/4 landscapes that expect uppercase names receive the name exactly as typed in HubSpot.

## Scope

In: `uppercaseOrganizationName` boolean in `s4BusinessPartnerCreation`, read by the config repository
and applied to `OrganizationBPName1` by the BP payload builder.
Out: other name fields, person names, B1 paths, SAP or Mongo writes.

## Constraints

- Default off: tenants without the key keep an unchanged payload.
- Only literal `true` enables it.
- No tenant or customer names in code, commits or docs (use "a tenant").
- The Mongo config change is handed to the user as text.

## Tasks

- [x] T1 Config repository: normalize `uppercaseOrganizationName` to a boolean (default false). Test first.
- [x] T2 Payload builder: uppercase the final `OrganizationBPName1` for organizations when enabled. Test first.
- [x] T3 Tests for edge cases: accents, fallback name, person category, Name2 untouched, empty name.
- [x] T4 Docs: `docs/superpowers/specs/2026-12-12-s4-bp-name-uppercase.md`.

## Route declaration

Delegated direct: one bounded writer for T1-T4 (mapping done by the parent).

## Authorized scope

Allowed edit surfaces: `src/domain/business-partners/s4-business-partner-payload.service.js`,
`src/infrastructure/config/S4SalesDocumentConfigRepository.js`,
`tests/unit/domain/s4BusinessPartnerNameCase.test.js`,
`tests/unit/infrastructure/s4SalesDocumentConfigRepository.test.js`, this file, the spec above.

## Acceptance criteria

- Flag `true` uppercases `OrganizationBPName1` (accents preserved), including the fallback name.
- Flag absent, false or non-boolean: payload unchanged.
- Person partners and other name fields untouched.
- New tests observed RED before GREEN.

## Checks

`NODE_OPTIONS=--experimental-vm-modules npx jest tests/unit/domain tests/unit/infrastructure/s4SalesDocumentConfigRepository.test.js`

## Delivery

Well under 400 changed lines: one PR, no chain. Strategy `ask-on-risk`.

## Progress

2026-12-12:
- RED observed: 13 failing (3 new payload tests, 7 new repository tests, 3 existing repository equality
  tests expecting the new default key).
- GREEN: domain + repository suites 65 suites / 1300 tests passing.
- Commit: see git log (feat(s4): optional uppercase organization name).
