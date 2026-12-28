// SAP exchange rate rows (type M, `C_CrcyExchangeRateTrend`), parsed. Shared by the credit limit
// notice and the price currency conversion so both read a rate the same way.

const ODATA_V2_DATE = /^\/Date\((-?\d+)\)\/$/;
const ISO_DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/;

// "YYYY-MM-DD" from an OData v2 date ("/Date(ms)/") or an ISO string; null for anything else.
export function readEffectiveDate(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  const odata = ODATA_V2_DATE.exec(text);

  if (odata) {
    return new Date(Number(odata[1])).toISOString().slice(0, 10);
  }

  return ISO_DATE_PREFIX.exec(text)?.[1] ?? null;
}

// AbsoluteExchangeRate is units of the SOURCE currency per 1 unit of the TARGET currency (verified
// for DOP, GTQ and CRC to USD only: amount in USD = amount / rate). A rate that is not a finite
// number above zero is unusable: null, and the caller must not compute anything.
export function parseExchangeRate(row) {
  const raw = row?.AbsoluteExchangeRate;
  const rate = typeof raw === 'string' ? Number(raw.trim()) : raw;

  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    return null;
  }

  return { rate, date: readEffectiveDate(row?.ExchangeRateEffectiveDate) };
}

export default { readEffectiveDate, parseExchangeRate };
