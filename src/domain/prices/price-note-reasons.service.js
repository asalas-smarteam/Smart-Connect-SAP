import { toNonEmptyString } from '#shared/utils/string.utils.js';
import { isSapUnavailableError } from '#domain/warehouses/stock-notice.service.js';

// Reasons a price line is skipped, and causes a whole price run fails, in the shape the seller note
// needs. The raw reason strings are produced by the price use case and kept as they always were
// (they land in the audit and in the notes of tenants that did not opt in), so the strings and the
// code that recognizes them live side by side here: a reason that changes in one place and not in
// the other is caught by the round-trip tests.
export const NO_PRICE_REASON = 'no ZPR0 condition record for the customer price list,'
  + ' the default price list or the product default';
export const MISSING_ID_REASON = 'line item has no id or hs_sku';

const CURRENCY_MISMATCH_PATTERN = /^condition currency (\S+) does not match the deal currency (\S+)$/;

export function buildCurrencyMismatchReason(currency, dealCurrency) {
  return `condition currency ${currency} does not match the deal currency ${dealCurrency}`;
}

export const SKIP_REASON_KEYS = Object.freeze({
  noPrice: 'noPrice',
  currencyMismatch: 'currencyMismatch',
  missingId: 'missingId',
  unknown: 'unknown',
});

// -> { key, currency?, dealCurrency? }. `key` plus the currencies is what lines are grouped by.
export function classifySkipReason(reason) {
  const text = toNonEmptyString(reason);

  if (!text || text === NO_PRICE_REASON) {
    return { key: SKIP_REASON_KEYS.noPrice };
  }

  if (text === MISSING_ID_REASON) {
    return { key: SKIP_REASON_KEYS.missingId };
  }

  const mismatch = CURRENCY_MISMATCH_PATTERN.exec(text);

  if (mismatch) {
    return {
      key: SKIP_REASON_KEYS.currencyMismatch,
      currency: mismatch[1],
      dealCurrency: mismatch[2] === 'null' ? null : mismatch[2],
    };
  }

  return { key: SKIP_REASON_KEYS.unknown };
}

// Plain Spanish for a seller, neutral register (no voseo), no internal codes. `plural` is true when
// the row covers more than one line.
export function describeSkipReason(classification, { plural = false } = {}) {
  switch (classification?.key) {
    case SKIP_REASON_KEYS.noPrice:
      return plural
        ? 'SAP no tiene un precio vigente para estos productos'
        : 'SAP no tiene un precio vigente para este producto';
    case SKIP_REASON_KEYS.currencyMismatch:
      return classification.dealCurrency
        ? `El precio de SAP está en ${classification.currency} y el negocio está en ${classification.dealCurrency}`
        : `El precio de SAP está en ${classification.currency} y el negocio está en otra moneda`;
    case SKIP_REASON_KEYS.missingId:
      return 'No se pudo identificar la línea o su código de producto';
    default:
      return plural
        ? 'No se pudo calcular el precio de estas líneas'
        : 'No se pudo calcular el precio de esta línea';
  }
}

export const FAILURE_CATEGORIES = Object.freeze({
  sapUnavailable: 'sapUnavailable',
  sapAuth: 'sapAuth',
  sapRejected: 'sapRejected',
  hubspotFailed: 'hubspotFailed',
  configMissing: 'configMissing',
  multipleSalesAreaRows: 'multipleSalesAreaRows',
  noPricesResolved: 'noPricesResolved',
  generic: 'generic',
});

// Errors the price use case throws on purpose carry `noteReason`, so they are never recognized by
// their message. Everything else is classified by WHERE it failed (the recorded call that threw) and
// by its status; `failedCallTarget` is 'sap', 'hubspot' or null (not a recorded call).
export function classifyPriceFailure({ error, failedCallTarget = null } = {}) {
  const tagged = toNonEmptyString(error?.noteReason);

  if (tagged === 'manualPriceRead') {
    return FAILURE_CATEGORIES.hubspotFailed;
  }

  if (tagged && Object.hasOwn(FAILURE_CATEGORIES, tagged)) {
    return FAILURE_CATEGORIES[tagged];
  }

  if (failedCallTarget === 'hubspot') {
    return FAILURE_CATEGORIES.hubspotFailed;
  }

  if (failedCallTarget === 'sap') {
    if (isSapUnavailableError(error)) {
      return FAILURE_CATEGORIES.sapUnavailable;
    }

    const status = Number(error?.response?.status);

    return status === 401 || status === 403
      ? FAILURE_CATEGORIES.sapAuth
      : FAILURE_CATEGORIES.sapRejected;
  }

  return FAILURE_CATEGORIES.generic;
}

const FAILURE_TEXTS = Object.freeze({
  [FAILURE_CATEGORIES.sapUnavailable]: 'No se pudo conectar con SAP.',
  [FAILURE_CATEGORIES.sapAuth]: 'SAP no aceptó la conexión de la integración. Avisa a soporte.',
  [FAILURE_CATEGORIES.sapRejected]: 'SAP no pudo responder la consulta de precios. Avisa a soporte.',
  [FAILURE_CATEGORIES.hubspotFailed]: 'No se pudo guardar el resultado en HubSpot.',
  [FAILURE_CATEGORIES.configMissing]: 'Falta configuración de precios en la integración. Avisa a soporte.',
  [FAILURE_CATEGORIES.multipleSalesAreaRows]:
    'El cliente tiene más de un registro para esta área de ventas en SAP. Avisa a soporte.',
  [FAILURE_CATEGORIES.noPricesResolved]: 'SAP no tiene un precio vigente para ninguna de las líneas.',
  [FAILURE_CATEGORIES.generic]: 'Ocurrió un problema al calcular los precios. Avisa a soporte.',
});

export function describePriceFailure(category) {
  return FAILURE_TEXTS[category] ?? FAILURE_TEXTS[FAILURE_CATEGORIES.generic];
}

// Failures that go away by themselves: the seller only has to save a line again later.
export function isRetryableFailure(category) {
  return category === FAILURE_CATEGORIES.sapUnavailable
    || category === FAILURE_CATEGORIES.hubspotFailed;
}

export default {
  NO_PRICE_REASON,
  MISSING_ID_REASON,
  buildCurrencyMismatchReason,
  classifySkipReason,
  describeSkipReason,
  classifyPriceFailure,
  describePriceFailure,
  isRetryableFailure,
};
