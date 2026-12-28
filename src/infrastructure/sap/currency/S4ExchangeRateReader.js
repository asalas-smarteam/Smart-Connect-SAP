import { escapeODataString } from '#shared/utils/string.utils.js';

// Read-only SAP lookup of the latest exchange rate. It shares the (recorded) S/4 transport, so the
// call shows up in the SAP call audit. Used by the credit limit notice and the price currency
// conversion.
export const EXCHANGE_RATE_PATH = '/FAC_CURRENCY_EXCHANGE_RATE_SRV/C_CrcyExchangeRateTrend';
// Exchange rate type "M" (standard translation at average rate).
export const EXCHANGE_RATE_TYPE = 'M';

// The transport hands collections back already unwrapped as arrays; the other shapes are accepted
// defensively, like the other S/4 readers do.
export function readCollection(response) {
  if (Array.isArray(response)) {
    return response;
  }
  if (Array.isArray(response?.results)) {
    return response.results;
  }

  return Array.isArray(response?.value) ? response.value : [];
}

export function equalsLiteral(field, value) {
  return `${field} eq '${escapeODataString(value)}'`;
}

export class S4ExchangeRateReader {
  constructor({ transport }) {
    if (!transport) {
      throw new Error('transport is required for S4ExchangeRateReader');
    }
    this.transport = transport;
  }

  // The latest type M rate from `sourceCurrency` to `targetCurrency`, or null when SAP has none.
  async readExchangeRate({ sourceCurrency, targetCurrency }) {
    const filter = [
      equalsLiteral('SourceCurrency', sourceCurrency),
      equalsLiteral('TargetCurrency', targetCurrency),
      equalsLiteral('ExchangeRateType', EXCHANGE_RATE_TYPE),
    ].join(' and ');

    const response = await this.transport.request({
      method: 'get',
      path: EXCHANGE_RATE_PATH,
      query: {
        $filter: encodeURIComponent(filter),
        $orderby: encodeURIComponent('ExchangeRateEffectiveDate desc'),
        $top: 1,
      },
    });

    return readCollection(response)[0] ?? null;
  }
}

export default S4ExchangeRateReader;
