import { quoteODataString } from '../salesDocuments/S4SalesDocumentAdapter.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';
import { S4ExchangeRateReader, equalsLiteral, readCollection } from '../currency/S4ExchangeRateReader.js';

// Read-only SAP lookups of the credit limit notice. They share the (recorded) S/4 transport, so
// every call shows up in the SAP call audit.
const CREDIT_EXPOSURE_PATH = '/UI_CREDITEXPOSURE_DISPLAY/CreditExposure';
const SALES_QUOTATION_PATH = '/API_SALES_QUOTATION_SRV/A_SalesQuotation';
const QUOTATION_TOTALS_SELECT = 'TotalNetAmount,TransactionCurrency,TotalCreditCheckStatus';

export class S4CreditExposureReader {
  constructor({ transport }) {
    if (!transport) {
      throw new Error('transport is required for S4CreditExposureReader');
    }
    this.transport = transport;
    this.exchangeRateReader = new S4ExchangeRateReader({ transport });
  }

  // Rows of the customer's credit account in one credit segment. An empty list means the customer
  // has no credit account there. Amounts are strings in the segment currency.
  async readCreditExposure({ cardCode, creditSegment }) {
    const filter = [
      equalsLiteral('BusinessPartner', cardCode),
      equalsLiteral('CreditSegment', creditSegment),
    ].join(' and ');

    const response = await this.transport.request({
      method: 'get',
      path: CREDIT_EXPOSURE_PATH,
      query: { $filter: encodeURIComponent(filter) },
    });

    return readCollection(response);
  }

  // The latest type M rate from `sourceCurrency` to `targetCurrency`, or null when SAP has none.
  async readExchangeRate({ sourceCurrency, targetCurrency }) {
    return this.exchangeRateReader.readExchangeRate({ sourceCurrency, targetCurrency });
  }

  // Only the three header fields the notice needs. TotalNetAmount is SAP's NET value (before tax).
  async readQuotationTotals({ quotationId }) {
    const id = toNonEmptyString(quotationId);

    if (!id) {
      throw new Error('quotation id is required');
    }

    return this.transport.request({
      method: 'get',
      path: `${SALES_QUOTATION_PATH}(${quoteODataString(id)})`,
      query: { $select: QUOTATION_TOTALS_SELECT },
    });
  }
}

export default S4CreditExposureReader;
