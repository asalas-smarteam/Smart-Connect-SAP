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
- Entity and field names are standard names not yet verified against the tenant `$metadata`.
- No tenant or customer names in code, commits or docs.

## Tasks

- [x] T1 Config: normalize `extendExisting` (enabled literal true, default field lists). Test first.
- [x] T2 Domain helper `resolveS4CompanyCode` (channel > org > defaults). Test first.
- [x] T3 `S4BusinessPartnerExtender` (all scenarios and errors). Test first.
- [ ] T4 Resolver wiring in both found branches + factory + spec doc.

## Route declaration

Delegated direct: one writer, 2+ non-trivial files.

## Verification evidence

(filled in as tasks close)
