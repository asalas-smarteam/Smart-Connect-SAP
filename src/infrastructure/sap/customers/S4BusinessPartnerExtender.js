import { resolveS4CompanyCode, resolveS4CompanyOverlayFields } from '#domain/business-partners/s4-business-partner-company-code.service.js';
import { resolveS4SalesAreaOverlayFields } from '#domain/business-partners/s4-business-partner-sales-area-overlay.service.js';
import { PermanentWebhookError } from '#shared/errors/index.js';
import { escapeODataString, toNonEmptyString } from '#shared/utils/string.utils.js';

// Standard S/4 API_BUSINESS_PARTNER names. The A_Customer expand shape and the field names read
// back from it were confirmed on a real response; the POST body names are still unconfirmed,
// which is why the copied fields are configuration-driven.
const CUSTOMER_PATH = '/API_BUSINESS_PARTNER/A_Customer';
const CUSTOMER_COMPANY_PATH = '/API_BUSINESS_PARTNER/A_CustomerCompany';
const CUSTOMER_SALES_AREA_PATH = '/API_BUSINESS_PARTNER/A_CustomerSalesArea';
const SALES_GROUP_FIELD = 'SalesGroup';

// OData v2 may deliver a navigation property as a plain array (the transport unwraps envelopes)
// or still wrapped as { results: [...] }.
function readEntries(value) {
  if (Array.isArray(value)) {
    return value;
  }

  return Array.isArray(value?.results) ? value.results : [];
}

function sameText(left, right) {
  return toNonEmptyString(left) === toNonEmptyString(right);
}

function copyFields(source, fields) {
  const copied = {};

  for (const field of fields) {
    if (toNonEmptyString(source?.[field])) {
      copied[field] = source[field];
    }
  }

  return copied;
}

function isSalesAreaComplete(salesArea) {
  return Boolean(
    toNonEmptyString(salesArea?.salesOrganization)
    && toNonEmptyString(salesArea?.distributionChannel)
    && toNonEmptyString(salesArea?.division)
  );
}

// Extends an EXISTING customer to the deal's company code and sales area by copying configured
// fields from the customer's own data, so the quotation does not fail with "customer does not
// exist in the company code / sales area". New customers are created by the resolver and are
// never extended. Nothing is cached and write errors propagate as they are.
export class S4BusinessPartnerExtender {
  constructor({ transport, logger = { warn: () => {} } } = {}) {
    if (!transport) {
      throw new Error('transport is required for S4BusinessPartnerExtender');
    }
    this.transport = transport;
    this.logger = logger;
  }

  async readCustomer(businessPartner) {
    try {
      return await this.transport.request({
        method: 'get',
        path: `${CUSTOMER_PATH}('${encodeURIComponent(escapeODataString(businessPartner))}')`,
        query: { $expand: 'to_CustomerCompany,to_CustomerSalesArea' },
      });
    } catch (error) {
      if (error?.response?.status === 404) {
        throw new PermanentWebhookError(
          `Business partner ${businessPartner} is not a customer (A_Customer not found): only existing customers can be extended`
        );
      }
      throw error;
    }
  }

  // Returns null when the feature is off or does not apply; otherwise { extended, requests }
  // where `requests` lists what was written (paths and keys only, no field values).
  //
  // `beforeWrites` is optional. When given, it is awaited with the customer data this method
  // already read (`{ customer, salesAreaPlan }`) after everything was validated and before the
  // first write, so a caller can refuse the customer without a second read and without the
  // customer having been extended. It is not called when nothing is read (feature off).
  async ensureExtended({
    businessPartner,
    salesArea,
    creationConfig,
    created = false,
    category = 'organization',
    beforeWrites = null,
  } = {}) {
    const settings = creationConfig?.extendExisting;
    const key = toNonEmptyString(businessPartner);

    if (settings?.enabled !== true || created || !key) {
      return null;
    }

    const companyCode = resolveS4CompanyCode(creationConfig, salesArea, category);
    const salesAreaComplete = isSalesAreaComplete(salesArea);
    const result = { extended: { company: false, salesArea: false }, requests: [] };

    if (!companyCode) {
      this.logger?.warn?.({
        msg: 'S/4 customer company extension skipped: no CompanyCode could be resolved from the creation config',
        businessPartner: key,
      });
    }

    if (!companyCode && !salesAreaComplete) {
      return result;
    }

    const customer = await this.readCustomer(key);

    // Validated before any write so a sales area that cannot be built leaves the customer untouched.
    const salesAreaPlan = salesAreaComplete
      ? this.planSalesArea({ key, salesArea, customer, settings, creationConfig })
      : null;

    await beforeWrites?.({ customer, salesAreaPlan });

    if (companyCode) {
      await this.extendCompany({ key, companyCode, customer, settings, result, salesArea, creationConfig });
    }

    if (salesAreaPlan) {
      await this.extendSalesArea({ key, plan: salesAreaPlan, result });
    }

    return result;
  }

  async extendCompany({ key, companyCode, customer, settings, result, salesArea, creationConfig }) {
    const entries = readEntries(customer?.to_CustomerCompany);

    if (entries.some((entry) => sameText(entry?.CompanyCode, companyCode))) {
      return;
    }

    if (entries.length === 0) {
      throw new PermanentWebhookError(
        `Customer ${key} has no company data to copy the reconciliation account from: it cannot be extended to company code ${companyCode}`
      );
    }

    await this.transport.request({
      method: 'post',
      path: CUSTOMER_COMPANY_PATH,
      body: {
        Customer: key,
        CompanyCode: companyCode,
        ...copyFields(entries[0], settings.companyFields),
        // Configured company values (e.g. the reconciliation account of this channel) win over
        // what the customer has in another company code.
        ...resolveS4CompanyOverlayFields(creationConfig, salesArea),
      },
    });
    result.extended.company = true;
    result.requests.push({ path: CUSTOMER_COMPANY_PATH, Customer: key, CompanyCode: companyCode });
  }

  // Returns null when the sales area already exists, else { target, fields } ready to POST.
  planSalesArea({ key, salesArea, customer, settings, creationConfig }) {
    const entries = readEntries(customer?.to_CustomerSalesArea);
    const target = {
      SalesOrganization: toNonEmptyString(salesArea.salesOrganization),
      DistributionChannel: toNonEmptyString(salesArea.distributionChannel),
      Division: toNonEmptyString(salesArea.division),
    };

    if (entries.some((entry) => Object.keys(target).every((field) => sameText(entry?.[field], target[field])))) {
      return null;
    }

    if (entries.length === 0) {
      throw new PermanentWebhookError(
        `Customer ${key} has no sales area data to copy payment terms and pricing procedure from: it cannot be extended to sales area ${target.SalesOrganization}/${target.DistributionChannel}/${target.Division}`
      );
    }

    const source = entries.find((entry) => sameText(entry?.SalesOrganization, target.SalesOrganization)) ?? entries[0];

    // Copied from the source entry, then the creation config overlays win; the deal's own keys
    // always come last. The sales group is never copied: it is only valid for its own sales
    // office, so it must come from the overlays.
    const fields = {
      ...copyFields(source, settings.salesAreaFields.filter((field) => field !== SALES_GROUP_FIELD)),
      ...resolveS4SalesAreaOverlayFields(creationConfig, salesArea),
    };

    if (!toNonEmptyString(fields[SALES_GROUP_FIELD])) {
      throw new PermanentWebhookError(
        `No ${SALES_GROUP_FIELD} is configured for sales organization ${target.SalesOrganization}: set bySalesOrganization.${target.SalesOrganization}.CustomerSalesArea.${SALES_GROUP_FIELD} in the s4BusinessPartnerCreation config; customer ${key} cannot be extended to sales area ${target.SalesOrganization}/${target.DistributionChannel}/${target.Division}`
      );
    }
    // The deal's currency is applied last: the customer's currency in another society must not
    // leak into this one. Without a deal currency the copied value stays.
    const dealCurrency = toNonEmptyString(salesArea.currency);
    if (dealCurrency) {
      fields.Currency = dealCurrency;
    }

    const missing = settings.salesAreaFields.filter((field) => !toNonEmptyString(fields[field]));

    if (missing.length > 0) {
      throw new PermanentWebhookError(
        `Required sales area fields are empty in the customer's own data and in the creation config (${missing.join(', ')}): customer ${key} cannot be extended to sales area ${target.SalesOrganization}/${target.DistributionChannel}/${target.Division}`
      );
    }

    return { target, fields };
  }

  async extendSalesArea({ key, plan, result }) {
    const { target, fields } = plan;

    await this.transport.request({
      method: 'post',
      path: CUSTOMER_SALES_AREA_PATH,
      body: { ...fields, Customer: key, ...target },
    });
    result.extended.salesArea = true;
    result.requests.push({ path: CUSTOMER_SALES_AREA_PATH, Customer: key, ...target });
  }
}

export default S4BusinessPartnerExtender;
