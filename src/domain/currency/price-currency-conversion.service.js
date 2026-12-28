import { toNonEmptyString } from '#shared/utils/string.utils.js';

// Price currency conversion (opt-in per tenant, `s4PriceList.currencyConversion`). When the SAP
// price is in another currency than the deal, the price is converted with SAP's latest type M rate
// instead of leaving the line without price. Everything here is pure.
//
// ASSUMPTION about the rates (verified only for DOP, GTQ and CRC against USD, same as the credit
// limit notice): SAP keeps one row per currency against USD, `AbsoluteExchangeRate` = units of that
// currency per 1 USD (indirect quotation). So USD <-> X is direct, and X <-> Y is converted through
// USD (two rates). A pair that does not go through USD is never read directly.
//
//   price in X (list in USD)   = price in USD * rate(X)
//   price in USD (list in X)   = price in X / rate(X)
//   price in Y (list in X)     = price in X / rate(X) * rate(Y)

export const RATE_PIVOT_CURRENCY = 'USD';

const DAY_MS = 24 * 60 * 60 * 1000;

function normalizeCurrency(value) {
  return toNonEmptyString(value)?.toUpperCase() ?? null;
}

// The currencies whose "per 1 USD" rate must be read to convert `from` into `to`.
export function listRequiredRateCurrencies(fromCurrency, toCurrency) {
  const from = normalizeCurrency(fromCurrency);
  const to = normalizeCurrency(toCurrency);

  if (!from || !to || from === to) {
    return [];
  }

  return [from, to].filter((currency) => currency !== RATE_PIVOT_CURRENCY);
}

// `rateDate` is "YYYY-MM-DD" (as parseExchangeRate returns it). No limit configured: always true.
// With a limit, a rate with no usable date cannot be proven recent, so it does not pass.
export function isRateWithinMaxAge(rateDate, { now, maxAgeDays = null } = {}) {
  if (maxAgeDays === null || maxAgeDays === undefined) {
    return true;
  }

  const rateTime = typeof rateDate === 'string' ? Date.parse(`${rateDate}T00:00:00Z`) : Number.NaN;
  const current = now instanceof Date ? now : new Date(now);

  if (!Number.isFinite(rateTime) || Number.isNaN(current.getTime())) {
    return false;
  }

  const today = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());

  return (today - rateTime) / DAY_MS <= maxAgeDays;
}

function readUsableRate(entry) {
  const rate = entry?.rate;

  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? entry : null;
}

/**
 * Converts `amount` from `fromCurrency` to `toCurrency`. `rates` maps each required currency (see
 * listRequiredRateCurrencies) to `{ rate, date }` as parseExchangeRate returns it. Returns
 * `{ price, fromCurrency, toCurrency, multiplier, rateDate }` or null when it cannot be done
 * safely: unusable amount, a missing, zero, negative or non-numeric rate, or a rate older than
 * `maxAgeDays`. `multiplier` is how many `toCurrency` one `fromCurrency` is worth; `rateDate` is the
 * OLDEST date of the rates used (null when one of them has no date). The price is not rounded.
 */
export function convertPriceViaPivot({
  amount, fromCurrency, toCurrency, rates = {}, now = new Date(), maxAgeDays = null,
}) {
  const from = normalizeCurrency(fromCurrency);
  const to = normalizeCurrency(toCurrency);
  const required = listRequiredRateCurrencies(from, to);

  if (required.length === 0 || typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return null;
  }

  const used = [];

  for (const currency of required) {
    const entry = readUsableRate(rates?.[currency]);

    if (!entry || !isRateWithinMaxAge(entry.date, { now, maxAgeDays })) {
      return null;
    }

    used.push(entry);
  }

  const fromPerPivot = from === RATE_PIVOT_CURRENCY ? 1 : readUsableRate(rates[from]).rate;
  const toPerPivot = to === RATE_PIVOT_CURRENCY ? 1 : readUsableRate(rates[to]).rate;
  const price = (amount * toPerPivot) / fromPerPivot;
  const dates = used.map((entry) => entry.date);
  const rateDate = dates.every(Boolean) ? [...dates].sort()[0] : null;

  if (!Number.isFinite(price) || price <= 0) {
    return null;
  }

  return {
    price,
    fromCurrency: from,
    toCurrency: to,
    multiplier: toPerPivot / fromPerPivot,
    rateDate,
  };
}

// "1,234.50": two decimals, thousands separator.
export function formatAmount(value) {
  return Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Up to 8 decimals, no thousands separator, no trailing zeros (0.01659751, 60.25).
export function formatMultiplier(value) {
  return Number(value).toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 8 });
}

export default {
  RATE_PIVOT_CURRENCY,
  listRequiredRateCurrencies,
  isRateWithinMaxAge,
  convertPriceViaPivot,
  formatAmount,
  formatMultiplier,
};
