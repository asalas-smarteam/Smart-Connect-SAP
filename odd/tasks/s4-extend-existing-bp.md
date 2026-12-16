# s4-extend-existing-bp

Branch: `feat/s4-extend-existing-bp` (from `origin/main` d7f6f1a). Worktree:
`~/smartprojects/Smart-Connect-SAP-worktrees/s4-extend-existing-bp`. Not pushed.

## Objective

An S/4 business partner that already exists but lacks the deal's company code and/or sales area is
extended before the quotation is created, copying reconciliation account and payment terms (company
level) and payment terms plus customer pricing procedure (sales-area level) from its own data.

## Scope

In: optional `extendExisting` config block, company-code resolution helper, extender collaborator,
resolver wiring in both "found" branches, spec doc.
Out: creation path, B1, application layer, any SAP or Mongo write from this work.

## Constraints

- Disabled by default; no extra requests when disabled.
- Read names confirmed from a real response (see the spec); POST body names still unconfirmed.
- No tenant or customer names in code, commits or docs.

## Tasks

- [x] T1 Config: normalize `extendExisting` (enabled literal true, default field lists). Test first.
- [x] T2 Domain helper `resolveS4CompanyCode` (channel > org > defaults). Test first.
- [x] T3 `S4BusinessPartnerExtender` (all scenarios and errors). Test first.
- [x] T4 Resolver wiring in both found branches + factory + spec doc.
- [x] T5 Fix (branch `fix/s4-extend-existing-bp-fields`): real SAP rejected the sales-area POST (mandatory
  KNVV fields missing; `PaymentTerms` is not a sales-area field, it is `CustomerPaymentTerms`). New default
  list, creation-config overlay precedence (`resolveS4SalesAreaOverlayFields`), pre-write required-field
  check (`PermanentWebhookError`, no POST). Test first.

## Route declaration

Delegated direct: one writer, 2+ non-trivial files.

## Verification evidence

- RED observed before each task (config/helper 13 failing, extender module missing, resolver 4 failing).
- Final results recorded in the writer report (focused tests, architecture test, full suites).
- Factory untouched: the resolver builds its default extender from the same (recorded) transport.
- Commits: config+helper, extender, resolver wiring.
- T5 RED observed (15 failing tests) before the fix; commit identity recorded below.
- Commit: 6177743 (fix(s4): copy the mandatory sales area fields when extending an existing partner).
