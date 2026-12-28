import { parseExchangeRate } from '#domain/currency/exchange-rate.service.js';
import {
  convertPriceViaPivot,
  listRequiredRateCurrencies,
} from '#domain/currency/price-currency-conversion.service.js';
import { SCALE_REASONS, applyQuantityScale } from '#domain/prices/s4-price-scale.service.js';
import { normalizeNumber, toNonEmptyString } from '#shared/utils/string.utils.js';

// The SAP list price the price floor notice compares against, adjusted the same way the line item
// price sync prices the line (see `s4PriceList.quantityScales` and `s4PriceList.currencyConversion`).
// Order, as in the sync: the quantity tier FIRST, the currency conversion SECOND; the maximum
// discount percentage is applied by the caller afterwards. Everything here is pure; both options
// are off unless the caller passes them, and off the list price is returned untouched.

export const LIST_PRICE_SKIP_REASONS = Object.freeze({
  NO_USABLE_RATE: 'no_usable_exchange_rate',
  RATE_READER_MISSING: 'exchange_rate_reader_missing',
});

function normalizeCurrency(value) {
  return toNonEmptyString(value)?.toUpperCase() ?? null;
}

// The "per 1 USD" rates needed to bring every list price into the currency of its line, as
// `{ rates: { DOP: { rate, date } | null }, ... }`. `readRate({ sourceCurrency, targetCurrency })`
// is the SAP read (pivot currency as target); a failed or empty read is a null entry, never a throw.
export async function collectListPriceRates({
  pairs, readRate, pivotCurrency, onError = () => {},
}) {
  const rates = {};
  const currencies = new Set();

  for (const [from, to] of pairs) {
    listRequiredRateCurrencies(from, to).forEach((currency) => currencies.add(currency));
  }

  for (const currency of currencies) {
    try {
      // eslint-disable-next-line no-await-in-loop
      rates[currency] = parseExchangeRate(await readRate({ sourceCurrency: currency, targetCurrency: pivotCurrency }));
    } catch (error) {
      rates[currency] = null;
      onError({ currency, error });
    }
  }

  return rates;
}

// Returns { listPrice, scaleReason, conversion } where `listPrice` is the adjusted entry or null when
// the line must not be compared (no usable rate). `scaleReason` is the reason code of the tier step
// (null when the option is off).
export function adjustListPriceForLine({
  listPrice,
  quantity,
  lineCurrency,
  quantityScales = false,
  conversion = null,
}) {
  let adjusted = listPrice;
  let scaleReason = null;

  if (quantityScales === true) {
    if (listPrice?.scale) {
      const applied = applyQuantityScale({
        resolved: { price: normalizeNumber(listPrice.price, 0), conditionRecord: listPrice.conditionRecord ?? null },
        candidate: {
          conditionQuantity: listPrice.conditionQuantity,
          conditionQuantityUnit: listPrice.conditionQuantityUnit,
          conditionCurrency: listPrice.currency,
        },
        scale: listPrice.scale,
        quantity,
      });

      scaleReason = applied.reason;
      adjusted = { ...listPrice, price: applied.resolved.price };
    } else {
      scaleReason = listPrice?.scaleReason ?? SCALE_REASONS.READ_FAILED;
    }
  }

  const from = normalizeCurrency(adjusted?.currency);
  const to = normalizeCurrency(lineCurrency);

  if (conversion && from && to && from !== to) {
    const converted = convertPriceViaPivot({
      amount: normalizeNumber(adjusted.price, null),
      fromCurrency: from,
      toCurrency: to,
      rates: conversion.rates,
      now: conversion.now,
      maxAgeDays: conversion.maxAgeDays ?? null,
    });

    if (!converted) {
      return { listPrice: null, scaleReason, conversion: null };
    }

    return {
      listPrice: { ...adjusted, price: converted.price, currency: to },
      scaleReason,
      conversion: {
        fromCurrency: from, toCurrency: to, multiplier: converted.multiplier, rateDate: converted.rateDate,
      },
    };
  }

  return { listPrice: adjusted, scaleReason, conversion: null };
}

export default adjustListPriceForLine;
