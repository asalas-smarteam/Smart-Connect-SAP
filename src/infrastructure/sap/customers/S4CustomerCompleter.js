import { resolveS4AccountingClerk } from '#domain/business-partners/s4-business-partner-rules.service.js';
import { escapeODataString, toNonEmptyString } from '#shared/utils/string.utils.js';

const CUSTOMER_PATH = '/API_BUSINESS_PARTNER/A_Customer';

// The custom service receives the key exactly as the table stores it: ten positions.
function toCustomerKey(businessPartner) {
  const key = toNonEmptyString(businessPartner);
  return key && /^\d+$/.test(key) ? key.padStart(10, '0') : key;
}

// Data SAP does not take (or does not keep) in the create call. It runs after the customer already
// exists, so a failure never stops the quotation: it is logged and returned for the audit.
export class S4CustomerCompleter {
  constructor({ transport, logger = { warn: () => {} } } = {}) {
    if (!transport) {
      throw new Error('transport is required for S4CustomerCompleter');
    }
    this.transport = transport;
    this.logger = logger;
  }

  async attempt(step, businessPartner, request) {
    try {
      await this.transport.request(request);
      return { step, ok: true };
    } catch (error) {
      this.logger?.warn?.({
        msg: 'S/4 customer completion step failed; the quotation continues',
        step,
        businessPartner,
        status: error?.response?.status ?? null,
        error: error?.message,
      });
      return { step, ok: false, status: error?.response?.status ?? null, error: error?.message ?? null };
    }
  }

  // General customer fields (tax number type, tax class) repeated once the customer exists.
  async completeGeneralData({ businessPartner, customer, fields = [] }) {
    const body = Object.fromEntries(
      fields.filter((field) => toNonEmptyString(customer?.[field])).map((field) => [field, customer[field]])
    );

    if (Object.keys(body).length === 0) {
      return null;
    }

    return this.attempt('generalData', businessPartner, {
      method: 'patch',
      path: `${CUSTOMER_PATH}('${encodeURIComponent(escapeODataString(businessPartner))}')`,
      body,
    });
  }

  // One POST per company code that was just created for the customer.
  async sendAccountingClerk({ businessPartner, companyCode, salesArea, accountingClerk }) {
    if (accountingClerk?.enabled !== true || !toNonEmptyString(companyCode)) {
      return null;
    }

    const clerk = resolveS4AccountingClerk({
      salesArea,
      accountingClerk: { ...accountingClerk, onMissing: 'warn' },
    });

    if (!clerk) {
      this.logger?.warn?.({
        msg: 'S/4 customer without accounting clerk: no value for this sales organization and channel',
        businessPartner,
        salesOrganization: salesArea?.salesOrganization ?? null,
        distributionChannel: salesArea?.distributionChannel ?? null,
      });
      return { step: 'accountingClerk', ok: false, status: null, error: 'clerkNotConfigured' };
    }

    return this.attempt('accountingClerk', businessPartner, {
      method: 'post',
      path: accountingClerk.path,
      body: {
        Customer: toCustomerKey(businessPartner),
        CompanyCode: companyCode,
        ...(accountingClerk.previousAccount ? { PreviousAccount: accountingClerk.previousAccount } : {}),
        PersonnelNumber: clerk,
      },
    });
  }
}

export default S4CustomerCompleter;
