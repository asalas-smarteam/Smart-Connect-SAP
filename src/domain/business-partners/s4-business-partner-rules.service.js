import { expandS4ODataKeys } from '#domain/sap/s4-odata-payload.service.js';
import { PermanentWebhookError } from '#shared/errors/index.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';

// Opt-in checks a tenant can turn on for NEW S/4 customers. Every rule is a no-op when its config
// block is absent. The messages are shown to the seller in the deal note, hence in Spanish.

const NAME_FIELD_LENGTH = 40;
const NAME_FIELDS = ['OrganizationBPName1', 'OrganizationBPName2'];

const SALES_AREA_FIELD_LABELS = {
  Currency: 'moneda',
  PriceListType: 'lista de precios',
  CustomerPriceGroup: 'grupo de precios',
  SalesDistrict: 'zona de ventas',
};

export function readS4TaxIdentification(mappedCompany) {
  const entry = expandS4ODataKeys(mappedCompany || {})?.to_BusinessPartnerTax;
  const tax = Array.isArray(entry) ? entry[0] : entry;

  return {
    type: toNonEmptyString(tax?.BPTaxType)?.toUpperCase() ?? null,
    number: toNonEmptyString(tax?.BPTaxNumber),
  };
}

// `rules` maps a tax type to its exact number of digits, e.g. { DO1: { digits: 9, label: 'RNC' } }.
// Types without a rule only need a non-empty number. Persons keep an empty number.
export function assertS4TaxIdentification({ mappedCompany, validation, category = 'organization' }) {
  if (validation?.enabled !== true) {
    return;
  }

  const { type, number } = readS4TaxIdentification(mappedCompany);

  if (!number) {
    if (category === 'person') {
      return;
    }
    throw new PermanentWebhookError(
      'El cliente no tiene número de identificación fiscal. Completa el RNC o la cédula en la empresa y vuelve a enviar la cotización.'
    );
  }

  if (!type) {
    throw new PermanentWebhookError(
      'El cliente no tiene tipo de identificación fiscal. Elige el tipo en la empresa y vuelve a enviar la cotización.'
    );
  }

  const rule = Object.hasOwn(validation.byTaxType, type) ? validation.byTaxType[type] : null;

  if (rule && !new RegExp(`^\\d{${rule.digits}}$`).test(number)) {
    throw new PermanentWebhookError(
      `El número de ${rule.label} "${number}" no es válido: debe tener ${rule.digits} dígitos, sin guiones ni espacios. Corrígelo en la empresa y vuelve a enviar la cotización.`
    );
  }
}

// SAP keeps the organization name in 40-character fields. The cut goes at the last space that
// fits, so no word is broken, unless that would leave more than 40 characters for the second one.
export function splitS4OrganizationName(name) {
  const text = toNonEmptyString(name)?.replace(/\s+/g, ' ') ?? '';

  if (text.length <= NAME_FIELD_LENGTH) {
    return { [NAME_FIELDS[0]]: text };
  }

  if (text.length > NAME_FIELD_LENGTH * 2) {
    throw new PermanentWebhookError(
      `La razón social tiene ${text.length} caracteres y SAP acepta hasta ${NAME_FIELD_LENGTH * 2}. Acórtala en la empresa y vuelve a enviar la cotización.`
    );
  }

  const lastSpace = text.lastIndexOf(' ', NAME_FIELD_LENGTH);
  const fitsAtSpace = lastSpace > 0 && text.length - lastSpace - 1 <= NAME_FIELD_LENGTH;
  const cut = fitsAtSpace ? lastSpace : NAME_FIELD_LENGTH;

  return {
    [NAME_FIELDS[0]]: text.slice(0, cut).trim(),
    [NAME_FIELDS[1]]: text.slice(cut).trim(),
  };
}

// `allowedValues` maps a sales-area field to its catalog, e.g. { Currency: ['DOP', 'USD'] }. An
// empty field passes: whether it is mandatory is SAP's decision or another rule's.
export function assertS4AllowedValues({ salesArea, allowedValues }) {
  for (const [field, allowed] of Object.entries(allowedValues ?? {})) {
    const value = toNonEmptyString(salesArea?.[field]);

    if (value && !allowed.includes(value)) {
      const label = SALES_AREA_FIELD_LABELS[field] ?? field;
      throw new PermanentWebhookError(
        `El valor "${value}" de ${label} no existe en SAP. Valores permitidos: ${allowed.join(', ')}.`
      );
    }
  }
}

function isMarkedExempt(company, exemptProperty) {
  const value = exemptProperty ? toNonEmptyString(company?.[exemptProperty])?.toLowerCase() : null;
  return ['true', 'yes', 'si', 'sí', '1'].includes(value);
}

// Fiscal classification of a new customer. Returns null when the rule is off; otherwise
// { exempt, taxNumberType }, where a null taxNumberType means "do not send the field".
// Order: excluded organization, then distribution channel, then exemption, then the default.
export function resolveS4FiscalClassification({ company, salesArea, rule }) {
  if (rule?.enabled !== true) {
    return null;
  }

  const exempt = isMarkedExempt(company, rule.exemptProperty);

  if (rule.excludedSalesOrganizations.includes(salesArea?.salesOrganization)) {
    return { exempt, taxNumberType: null };
  }

  const byChannel = rule.byDistributionChannel[salesArea?.distributionChannel] ?? null;
  return {
    exempt,
    taxNumberType: byChannel ?? (exempt ? rule.exempt : null) ?? rule.default ?? null,
  };
}

// The accounting clerk depends on the sales organization AND the channel together, which the two
// independent overlays cannot express. '*' is the row value for any channel.
export function resolveS4AccountingClerk({ salesArea, accountingClerk }) {
  if (accountingClerk?.enabled !== true) {
    return null;
  }

  const row = accountingClerk.bySalesOrganization[salesArea?.salesOrganization] ?? {};
  const clerk = row[salesArea?.distributionChannel] ?? row['*'] ?? null;

  if (!clerk && accountingClerk.onMissing === 'reject') {
    throw new PermanentWebhookError(
      `No hay empleado contable definido para la sociedad ${salesArea?.salesOrganization} en el canal ${salesArea?.distributionChannel}. No se creó el cliente en SAP: avisa al administrador de la integración.`
    );
  }

  return clerk;
}

export default {
  readS4TaxIdentification,
  assertS4TaxIdentification,
  splitS4OrganizationName,
  assertS4AllowedValues,
  resolveS4FiscalClassification,
  resolveS4AccountingClerk,
};
