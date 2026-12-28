import { PermanentWebhookError } from '#shared/errors/index.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';

// Credit terms check (opt-in per tenant, see `creditTermsCheck` in the s4BusinessPartnerCreation
// config): a customer whose payment terms are CREDIT terms and who does not hold the SAP business
// partner role that marks approved credit is rejected. The list of CASH terms is configuration,
// never code: any term not in that list is a credit term.
//
// Empty terms are never rejected: with no term there is nothing to evaluate, and the integration
// never invents one. An enabled option without a `cashTerms` list is not applied either (it would
// reject every customer), and a warning says so.

export const DEFAULT_CREDIT_ROLE = 'UKM000';

function normalizeCode(value) {
  return toNonEmptyString(value)?.toUpperCase() ?? null;
}

export function isCreditTermsViolation({ terms, roles, cashTerms, creditRole } = {}) {
  const term = normalizeCode(terms);
  const cash = (Array.isArray(cashTerms) ? cashTerms : []).map(normalizeCode).filter(Boolean);
  const role = normalizeCode(creditRole) ?? DEFAULT_CREDIT_ROLE;

  if (!term || cash.length === 0 || cash.includes(term)) {
    return false;
  }

  const held = (Array.isArray(roles) ? roles : []).map(normalizeCode);

  return !held.includes(role);
}

export function buildNewCustomerCreditMessage({ terms, creditRole }) {
  const role = toNonEmptyString(creditRole) ?? DEFAULT_CREDIT_ROLE;

  return `La condición de pago "${toNonEmptyString(terms)}" es a crédito y el cliente no tiene crédito aprobado en SAP (le falta el rol ${role}). No se creó el cliente ni la cotización. Cambia la condición de pago de la empresa a una de contado, o pide que aprueben el crédito del cliente en SAP, y vuelve a enviar la cotización.`;
}

export function buildExistingCustomerCreditMessage({ cardCode, terms, creditRole }) {
  const role = toNonEmptyString(creditRole) ?? DEFAULT_CREDIT_ROLE;

  return `El cliente ${cardCode} tiene la condición de pago "${toNonEmptyString(terms)}" (a crédito) y no tiene crédito aprobado en SAP (le falta el rol ${role}). No se creó la cotización. Pide que aprueben el crédito del cliente en SAP, o usa una condición de pago de contado, y vuelve a enviar la cotización.`;
}

// True when the check may run; otherwise warns (once per call) that the list of cash terms is
// missing and the check is NOT applied.
export function isCreditTermsCheckApplicable({ creditTermsCheck, logger, scope }) {
  if (Array.isArray(creditTermsCheck?.cashTerms) && creditTermsCheck.cashTerms.length > 0) {
    return true;
  }

  logger?.warn?.({
    msg: 'S/4 credit terms check not applied: creditTermsCheck.cashTerms is missing or empty',
    scope,
  });

  return false;
}

function readEntries(value) {
  if (Array.isArray(value)) {
    return value;
  }

  return Array.isArray(value?.results) ? value.results : [];
}

// Payment terms and role codes of the payload built for a NEW customer. No SAP call is involved.
export function readNewCustomerTermsAndRoles(createPayload) {
  const salesArea = readEntries(createPayload?.to_Customer?.to_CustomerSalesArea)[0];

  return {
    terms: toNonEmptyString(salesArea?.CustomerPaymentTerms),
    roles: readEntries(createPayload?.to_BusinessPartnerRole).map((role) => role?.BusinessPartnerRole),
  };
}

// Throws before anything is written in SAP when a new customer would be created with credit terms
// and without the credit role.
export function assertNewCustomerCreditTerms({ createPayload, creditTermsCheck, logger }) {
  if (creditTermsCheck?.newCustomers?.enabled !== true) {
    return;
  }

  if (!isCreditTermsCheckApplicable({ creditTermsCheck, logger, scope: 'newCustomers' })) {
    return;
  }

  const { terms, roles } = readNewCustomerTermsAndRoles(createPayload);
  const creditRole = creditTermsCheck.creditRole ?? DEFAULT_CREDIT_ROLE;

  if (isCreditTermsViolation({ terms, roles, cashTerms: creditTermsCheck.cashTerms, creditRole })) {
    throw new PermanentWebhookError(buildNewCustomerCreditMessage({ terms, creditRole }));
  }
}

// Payment terms an existing customer has in the document's sales area, read from a customer that
// was already fetched (`A_Customer` expanded with `to_CustomerSalesArea`). Null when it has no row
// for that sales area.
export function findSalesAreaPaymentTerms(customerSalesAreas, salesArea) {
  const wanted = {
    SalesOrganization: normalizeCode(salesArea?.salesOrganization),
    DistributionChannel: normalizeCode(salesArea?.distributionChannel),
    Division: normalizeCode(salesArea?.division),
  };
  const row = readEntries(customerSalesAreas).find((entry) => Object.entries(wanted)
    .every(([field, value]) => normalizeCode(entry?.[field]) === value));

  return row ? (toNonEmptyString(row.CustomerPaymentTerms) ?? '') : null;
}

export default {
  DEFAULT_CREDIT_ROLE,
  isCreditTermsViolation,
  buildNewCustomerCreditMessage,
  buildExistingCustomerCreditMessage,
  isCreditTermsCheckApplicable,
  readNewCustomerTermsAndRoles,
  assertNewCustomerCreditTerms,
  findSalesAreaPaymentTerms,
};
