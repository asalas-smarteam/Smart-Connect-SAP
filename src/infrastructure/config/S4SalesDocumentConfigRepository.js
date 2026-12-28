import { normalizeMaxDiscountPercent } from '#domain/prices/s4-price-floor-notice.service.js';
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
// (PaymentTerms). The first six listed here are mandatory for SAP to accept a sales area (KNVV).
const EXTEND_EXISTING_SALES_AREA_FIELDS = [
  'Currency',
  'SupplyingPlant',
  'ShippingCondition',
  'CustomerPaymentTerms',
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

const DEFAULT_CLERK_PATH = '/ZCREACION_BP_EXT_SRV/ZCustomerCompanyExtSet';

function toTextMap(value) {
  return Object.fromEntries(
    Object.entries(toPlainObject(value))
      .map(([key, entry]) => [key, typeof entry === 'string' ? toNonEmptyString(entry) : null])
      .filter(([, entry]) => entry)
  );
}

// The blocks below are opt-in: they are returned only when a literal boolean true enables them, so
// the config of a tenant that does not use them keeps its current shape.
function normalizeTaxIdValidation(raw) {
  if (raw?.enabled !== true) {
    return undefined;
  }

  const byTaxType = {};
  for (const [type, rule] of Object.entries(toPlainObject(raw.byTaxType))) {
    if (Number.isInteger(rule?.digits) && rule.digits > 0) {
      byTaxType[type.trim().toUpperCase()] = {
        digits: rule.digits,
        label: toNonEmptyString(rule.label) ?? type,
      };
    }
  }

  return { enabled: true, byTaxType };
}

function normalizeDuplicateCheck(raw) {
  const byTaxNumber = raw?.byTaxNumber === true;
  const byName = raw?.byName === true;
  // Only makes sense with byTaxNumber: it decides what to do with the customer that search found.
  const rejectLinkedElsewhere = byTaxNumber && raw?.rejectLinkedElsewhere === true;

  return byTaxNumber || byName
    ? { byTaxNumber, byName, ...(rejectLinkedElsewhere ? { rejectLinkedElsewhere } : {}) }
    : undefined;
}

function normalizeAllowedSalesAreaValues(raw) {
  const catalogs = Object.fromEntries(
    Object.entries(toPlainObject(raw))
      .map(([field, values]) => [field, toFieldNameList(values)])
      .filter(([, values]) => values.length > 0)
  );

  return Object.keys(catalogs).length > 0 ? catalogs : undefined;
}

function normalizeFiscalClassification(raw) {
  if (raw?.enabled !== true) {
    return undefined;
  }

  return {
    enabled: true,
    default: toNonEmptyString(raw.default),
    exempt: toNonEmptyString(raw.exempt),
    byDistributionChannel: toTextMap(raw.byDistributionChannel),
    excludedSalesOrganizations: toFieldNameList(raw.excludedSalesOrganizations),
    exemptProperty: toNonEmptyString(raw.exemptProperty),
  };
}

function normalizeAccountingClerk(raw) {
  if (raw?.enabled !== true) {
    return undefined;
  }

  return {
    enabled: true,
    path: toNonEmptyString(raw.path) ?? DEFAULT_CLERK_PATH,
    previousAccount: toNonEmptyString(raw.previousAccount),
    onMissing: raw.onMissing === 'reject' ? 'reject' : 'warn',
    bySalesOrganization: Object.fromEntries(
      Object.entries(toPlainObject(raw.bySalesOrganization)).map(([org, row]) => [org, toTextMap(row)])
    ),
  };
}

// Opt-in credit terms check: each of its two options (`newCustomers`, `existingCustomers`) turns on
// only with a literal `enabled: true`; with neither on the block is undefined and the config keeps
// its previous shape. `cashTerms` is shared and may come out empty: the check then does not apply
// (a warning is logged when it is evaluated), so a missing list can never reject every customer.
function normalizeCreditTermsCheck(raw) {
  const newCustomers = raw?.newCustomers?.enabled === true;
  const existingCustomers = raw?.existingCustomers?.enabled === true;

  if (!newCustomers && !existingCustomers) {
    return undefined;
  }

  const cashTerms = Array.isArray(raw.cashTerms)
    ? [...new Set(raw.cashTerms.map((term) => toNonEmptyString(term)?.toUpperCase()).filter(Boolean))]
    : [];

  return {
    cashTerms,
    creditRole: toNonEmptyString(raw.creditRole) ?? 'UKM000',
    ...(newCustomers ? { newCustomers: { enabled: true } } : {}),
    ...(existingCustomers ? { existingCustomers: { enabled: true } } : {}),
  };
}

function normalizeValidityCheck(raw) {
  return raw?.enabled === true
    ? { enabled: true, timeZone: toNonEmptyString(raw.timeZone) ?? 'UTC' }
    : undefined;
}

// Optional table of quotation types by sales area. Keys are "ORG/CHANNEL" or "CHANNEL" (spaces
// removed, upper case; the channel is not re-normalized, so "1" never matches "01"). Entries with
// an empty key or value are dropped. Undefined when nothing valid is left: the config is then
// identical to one without the table.
function normalizeQuotationTypeBySalesArea(raw) {
  const entries = Object.entries(toPlainObject(raw))
    .map(([key, value]) => [key.replace(/\s+/g, '').toUpperCase(), toNonEmptyString(value)])
    .filter(([key, value]) => key && value);

  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

// Opt-in incoterm rule: only a literal `enabled: true` turns it on. Channels are kept as written
// (SAP returns "02", so "2" never matches); excepted sales organizations are upper-cased. Without
// channels the rule defaults to export channel "02".
function normalizeIncotermCheck(raw) {
  if (raw?.enabled !== true) {
    return undefined;
  }

  const channels = toFieldNameList(raw.distributionChannels);

  return {
    enabled: true,
    distributionChannels: channels.length > 0 ? channels : ['02'],
    exceptSalesOrganizations: toFieldNameList(raw.exceptSalesOrganizations).map((org) => org.toUpperCase()),
  };
}

// Opt-in salesperson rule: only a literal `enabled: true` turns it on.
function normalizeSalesPersonCheck(raw) {
  return raw?.enabled === true ? { enabled: true } : undefined;
}

// Opt-in unit options (`priceUnit`, `quantityUnit`): only a literal `enabled: true` turns each one
// on. They are independent of each other and carry no further settings: the unit itself is read from
// the price condition record in SAP, never from the config.
function normalizeUnitOption(raw) {
  return raw?.enabled === true ? { enabled: true } : undefined;
}

// Opt-in header dates: only a literal `enabled: true` turns it on. The time zone has no default on
// purpose (a UTC default would send tomorrow's date in the evening): without it the event fails
// with a clear message instead of sending a wrong date.
function normalizeHeaderDates(raw) {
  return raw?.enabled === true
    ? { enabled: true, timeZone: toNonEmptyString(raw.timeZone) }
    : undefined;
}

// Opt-in `deleteQuotation` webhook event: only a literal `enabled: true` turns it on.
function normalizeDeleteQuotation(raw) {
  return raw?.enabled === true ? { enabled: true } : undefined;
}

// Opt-in credit limit notice: only a literal `enabled: true` turns it on. The credit segment is
// configuration, never code; without it the option stays on but the use case does not check
// anything and logs a warning (same stance as `creditTermsCheck.cashTerms`).
function normalizeCreditLimitNotice(raw) {
  if (raw?.enabled !== true) {
    return undefined;
  }

  return {
    enabled: true,
    creditSegment: typeof raw.creditSegment === 'string' ? toNonEmptyString(raw.creditSegment) : null,
  };
}

// Opt-in price floor notice: only a literal `enabled: true` turns it on. The percentages are
// configuration, never code. A percentage must be a finite number from 0 to 100; an invalid one is
// treated as not configured (a per-organization entry that is invalid is dropped, so that
// organization falls back to the general percentage). Organization keys are upper-cased, like the
// other per-organization tables. With the option on and no usable percentage the use case checks
// nothing and logs a warning.
function normalizePriceFloorNotice(raw) {
  if (raw?.enabled !== true) {
    return undefined;
  }

  const byOrganization = {};

  for (const [organization, percent] of Object.entries(toPlainObject(raw.maxDiscountPercentBySalesOrganization))) {
    const key = organization.trim().toUpperCase();
    const value = normalizeMaxDiscountPercent(percent);

    if (key && value !== null) {
      byOrganization[key] = value;
    }
  }

  return {
    enabled: true,
    maxDiscountPercent: normalizeMaxDiscountPercent(raw.maxDiscountPercent),
    maxDiscountPercentBySalesOrganization: byOrganization,
  };
}

function omitUndefined(value) {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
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
        ...omitUndefined({
          validityCheck: normalizeValidityCheck(raw.validityCheck),
          quotationTypeBySalesArea: normalizeQuotationTypeBySalesArea(raw.quotationTypeBySalesArea),
          incotermCheck: normalizeIncotermCheck(raw.incotermCheck),
          salesPersonCheck: normalizeSalesPersonCheck(raw.salesPersonCheck),
          headerDates: normalizeHeaderDates(raw.headerDates),
          priceUnit: normalizeUnitOption(raw.priceUnit),
          quantityUnit: normalizeUnitOption(raw.quantityUnit),
          deleteQuotation: normalizeDeleteQuotation(raw.deleteQuotation),
          creditLimitNotice: normalizeCreditLimitNotice(raw.creditLimitNotice),
          priceFloorNotice: normalizePriceFloorNotice(raw.priceFloorNotice),
        }),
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
        ...omitUndefined({
          splitOrganizationName: raw.splitOrganizationName === true || undefined,
          taxIdValidation: normalizeTaxIdValidation(raw.taxIdValidation),
          duplicateCheck: normalizeDuplicateCheck(raw.duplicateCheck),
          allowedSalesAreaValues: normalizeAllowedSalesAreaValues(raw.allowedSalesAreaValues),
          fiscalClassification: normalizeFiscalClassification(raw.fiscalClassification),
          completeCustomerFields: toFieldNameList(raw.completeCustomerFields).length > 0
            ? toFieldNameList(raw.completeCustomerFields)
            : undefined,
          accountingClerk: normalizeAccountingClerk(raw.accountingClerk),
          creditTermsCheck: normalizeCreditTermsCheck(raw.creditTermsCheck),
        }),
      };
    } catch (error) {
      console.error('s4BusinessPartnerCreation config read error:', error);
      return buildS4BusinessPartnerCreationDefaults();
    }
  }
}

export default S4SalesDocumentConfigRepository;
