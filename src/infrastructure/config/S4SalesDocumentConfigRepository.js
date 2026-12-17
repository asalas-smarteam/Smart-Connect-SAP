import { toNonEmptyString } from '#shared/utils/string.utils.js';

export const S4_SALES_DOCUMENT_CONFIG_KEY = 's4SalesDocument';
export const S4_BUSINESS_PARTNER_CREATION_CONFIG_KEY = 's4BusinessPartnerCreation';

// findOne directo, sin el upsert-on-missing de tenantConfiguration.service.getValue: un
// tenant B1 que nunca va a usar estas llaves no tiene por qué recibir documentos vacíos.
async function readConfiguration(Configuration, key) {
  if (typeof Configuration?.findOne !== 'function') {
    return null;
  }

  const query = Configuration.findOne({ key });
  const configuration = typeof query?.lean === 'function' ? await query.lean() : await query;

  return configuration?.value ?? null;
}

function toPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
}

function toStringList(value) {
  return Array.isArray(value)
    ? value.map((entry) => toNonEmptyString(entry)).filter(Boolean)
    : [];
}

const EXTEND_EXISTING_COMPANY_FIELDS = ['ReconciliationAccount', 'PaymentTerms'];
// A_CustomerSalesArea names the payment terms CustomerPaymentTerms, unlike A_CustomerCompany
// (PaymentTerms). The first six are mandatory for SAP to accept a sales area (KNVV).
const EXTEND_EXISTING_SALES_AREA_FIELDS = [
  'Currency',
  'SupplyingPlant',
  'ShippingCondition',
  'CustomerPaymentTerms',
  'SalesGroup',
  'CustomerAccountAssignmentGroup',
  'CustomerPricingProcedure',
];

// Field names must be real strings: toStringList would coerce 5 or {} into "5" / "[object Object]".
function toFieldNameList(value) {
  return Array.isArray(value)
    ? value.filter((entry) => typeof entry === 'string').map((entry) => toNonEmptyString(entry)).filter(Boolean)
    : [];
}

function buildExtendExistingDefaults() {
  return {
    enabled: false,
    companyFields: [...EXTEND_EXISTING_COMPANY_FIELDS],
    salesAreaFields: [...EXTEND_EXISTING_SALES_AREA_FIELDS],
  };
}

// Opt-in like uppercaseOrganizationName: only a literal boolean true enables it. An empty or
// invalid field list falls back to the standard list instead of silently copying nothing.
function normalizeExtendExisting(raw) {
  const block = toPlainObject(raw);
  const companyFields = toFieldNameList(block.companyFields);
  const salesAreaFields = toFieldNameList(block.salesAreaFields);

  return {
    enabled: block.enabled === true,
    companyFields: companyFields.length > 0 ? companyFields : [...EXTEND_EXISTING_COMPANY_FIELDS],
    salesAreaFields: salesAreaFields.length > 0 ? salesAreaFields : [...EXTEND_EXISTING_SALES_AREA_FIELDS],
  };
}

function normalizeCreationDefaults(rawDefaults) {
  return {
    BusinessPartner: toPlainObject(rawDefaults.BusinessPartner),
    BusinessPartnerRole: toStringList(rawDefaults.BusinessPartnerRole),
    Customer: toPlainObject(rawDefaults.Customer),
    CustomerCompany: toPlainObject(rawDefaults.CustomerCompany),
    CustomerSalesArea: toPlainObject(rawDefaults.CustomerSalesArea),
  };
}

// Person partners (category 1) may override each sub-key of the company defaults. A sub-key
// that is absent from `personDefaults` falls back to the company value; one that is present
// (even empty) wins, so a tenant can drop e.g. the company-code data for persons.
function resolvePersonDefaults(rawPersonDefaults, companyDefaults) {
  const person = normalizeCreationDefaults(rawPersonDefaults);
  const resolved = {};

  for (const key of Object.keys(companyDefaults)) {
    resolved[key] = Object.hasOwn(rawPersonDefaults, key)
      ? person[key]
      : structuredClone(companyDefaults[key]);
  }

  return resolved;
}

// Per-channel and per-sales-organization overlays: same sub-keys as `defaults`, keyed by the
// distribution channel or the sales organization code (matched exactly). Entries that
// are not plain objects are dropped, so a malformed table degrades to "no overlay".
function normalizeOverlays(rawTable) {
  const overlays = {};

  for (const [key, rawOverlay] of Object.entries(toPlainObject(rawTable))) {
    if (rawOverlay && typeof rawOverlay === 'object' && !Array.isArray(rawOverlay)) {
      overlays[key] = normalizeCreationDefaults(rawOverlay);
    }
  }

  return overlays;
}

// Optional header-level pricing condition fed from a HubSpot deal property. Kept only when both
// the condition type and the deal property are configured; anything else means "not configured"
// and the key is not emitted at all, so the payload stays identical to the pre-feature one.
function normalizeFreightCondition(rawFreightCondition) {
  if (
    !rawFreightCondition
    || typeof rawFreightCondition !== 'object'
    || Array.isArray(rawFreightCondition)
  ) {
    return undefined;
  }

  const conditionType = toNonEmptyString(rawFreightCondition.conditionType);
  const dealField = toNonEmptyString(rawFreightCondition.dealField);

  if (!conditionType || !dealField) {
    return undefined;
  }

  const currencyField = toNonEmptyString(rawFreightCondition.currencyField);

  return { conditionType, dealField, ...(currencyField ? { currencyField } : {}) };
}

export function buildS4SalesDocumentDefaults() {
  return {
    quotationType: null,
    salesOrganization: null,
    distributionChannel: null,
    division: null,
    salesPersonPartnerFunction: null,
    priceConditionType: null,
    editableHeaderFields: [],
  };
}

export function buildS4BusinessPartnerCreationDefaults() {
  return {
    findFallbackField: null,
    defaults: {
      BusinessPartner: {},
      BusinessPartnerRole: [],
      Customer: {},
      CustomerCompany: {},
      CustomerSalesArea: {},
    },
    personDefaults: {
      BusinessPartner: {},
      BusinessPartnerRole: [],
      Customer: {},
      CustomerCompany: {},
      CustomerSalesArea: {},
    },
    byDistributionChannel: {},
    bySalesOrganization: {},
    uppercaseOrganizationName: false,
    extendExisting: buildExtendExistingDefaults(),
  };
}

export class S4SalesDocumentConfigRepository {
  async getSalesDocumentConfig({ tenantModels, tenantContext } = {}) {
    const Configuration = tenantModels?.Configuration ?? tenantContext?.tenantModels?.Configuration;

    try {
      const raw = await readConfiguration(Configuration, S4_SALES_DOCUMENT_CONFIG_KEY);

      if (!raw || typeof raw !== 'object') {
        return buildS4SalesDocumentDefaults();
      }

      const freightCondition = normalizeFreightCondition(raw.freightCondition);

      return {
        quotationType: toNonEmptyString(raw.quotationType),
        salesOrganization: toNonEmptyString(raw.salesOrganization),
        distributionChannel: toNonEmptyString(raw.distributionChannel),
        division: toNonEmptyString(raw.division),
        salesPersonPartnerFunction: toNonEmptyString(raw.salesPersonPartnerFunction),
        priceConditionType: toNonEmptyString(raw.priceConditionType),
        // Reserved for the header-edit phase of the quotation update flow: the SAP header
        // fields a seller may change after creation. The current flow does not read it.
        editableHeaderFields: toFieldNameList(raw.editableHeaderFields),
        ...(freightCondition ? { freightCondition } : {}),
      };
    } catch (error) {
      console.error('s4SalesDocument config read error:', error);
      return buildS4SalesDocumentDefaults();
    }
  }

  async getBusinessPartnerCreationConfig({ tenantModels, tenantContext } = {}) {
    const Configuration = tenantModels?.Configuration ?? tenantContext?.tenantModels?.Configuration;

    try {
      const raw = await readConfiguration(Configuration, S4_BUSINESS_PARTNER_CREATION_CONFIG_KEY);

      if (!raw || typeof raw !== 'object') {
        return buildS4BusinessPartnerCreationDefaults();
      }

      const defaults = normalizeCreationDefaults(toPlainObject(raw.defaults));

      return {
        findFallbackField: toNonEmptyString(raw.findFallbackField),
        defaults,
        personDefaults: resolvePersonDefaults(toPlainObject(raw.personDefaults), defaults),
        byDistributionChannel: normalizeOverlays(raw.byDistributionChannel),
        bySalesOrganization: normalizeOverlays(raw.bySalesOrganization),
        // Only a literal boolean true opts in; "true", 1 and the like stay off.
        uppercaseOrganizationName: raw.uppercaseOrganizationName === true,
        extendExisting: normalizeExtendExisting(raw.extendExisting),
      };
    } catch (error) {
      console.error('s4BusinessPartnerCreation config read error:', error);
      return buildS4BusinessPartnerCreationDefaults();
    }
  }
}

export default S4SalesDocumentConfigRepository;
