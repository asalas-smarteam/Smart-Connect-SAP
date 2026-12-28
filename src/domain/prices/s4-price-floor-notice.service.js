import { normalizeNumber, toNonEmptyString } from '#shared/utils/string.utils.js';

// Price floor notice (opt-in per tenant, see `priceFloorNotice` in the s4SalesDocument config).
// After a quotation is created, the FINAL price of each line is compared with the SAP list price
// minus a maximum discount percentage, and ONE warning note listing every offending line is left on
// the deal. It never blocks anything.
//
// Everything here is pure. Prices are compared as integers scaled by 10^4 so float noise
// (100 * (1 - 0.1) = 90.00000000000001) can never turn an "exactly equal" into a warning.
//
// Units. Both sides are compared as the price of ONE unit:
//   * list price: rate / ConditionQuantity of the selected ZPR0 record (resolveS4PriceForMaterial
//     already returns it that way);
//   * final price: the manual condition sent on the item, divided by the quantity SAP prices it
//     per. With `priceUnit` on the item carries ConditionQuantity "1", so the rate IS the unit
//     price; without it SAP prices the rate per the pricing unit of the automatic record, so the
//     rate is divided by that record's ConditionQuantity.
//
// Currency. A line is compared only when the list price currency equals the line currency. There is
// no conversion here: a different or unknown currency simply means "no comparable list price".

const PRICE_SCALE = 10000;

export const PRICE_FLOOR_OUTCOMES = Object.freeze({
  NOTIFIED: 'notified',
  NOTE_NOT_WRITTEN: 'note_not_written',
  WITHIN_FLOOR: 'within_floor',
  NOTHING_TO_COMPARE: 'nothing_to_compare',
  NO_PERCENT: 'skipped_no_percent',
  NOT_WIRED: 'skipped_not_wired',
  FAILED: 'failed',
});

// A valid maximum discount is a finite number from 0 to 100 (both included). Anything else
// (strings, NaN, Infinity, negatives, above 100, null) counts as "not configured".
export function normalizeMaxDiscountPercent(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
    ? value
    : null;
}

// Percentage for a sales organization: its own entry when it has one, otherwise the general one.
// Null when neither is configured. The organization is compared upper-cased, like the keys the
// config normalizer stores.
export function resolveMaxDiscountPercent({ settings, salesOrganization }) {
  const organization = toNonEmptyString(salesOrganization)?.toUpperCase() ?? null;
  const byOrganization = organization
    ? normalizeMaxDiscountPercent(settings?.maxDiscountPercentBySalesOrganization?.[organization])
    : null;

  return byOrganization ?? normalizeMaxDiscountPercent(settings?.maxDiscountPercent);
}

function toScaled(value) {
  return Math.round(value * PRICE_SCALE);
}

// At least two decimals, up to four when the price really has them.
function formatScaled(scaled) {
  const sign = scaled < 0 ? '-' : '';
  const absolute = Math.abs(scaled);
  const whole = String(Math.trunc(absolute / PRICE_SCALE)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let decimals = String(absolute % PRICE_SCALE).padStart(4, '0');

  if (decimals.endsWith('00')) {
    decimals = decimals.slice(0, 2);
  } else if (decimals.endsWith('0')) {
    decimals = decimals.slice(0, 3);
  }

  return `${sign}${whole}.${decimals}`;
}

function formatMoney(currency, scaled) {
  return `${currency} ${formatScaled(scaled)}`;
}

// Unit price actually sent for one quotation item, or null when none was sent (SAP priced the line
// by itself) or it cannot be turned into a unit price.
function readFinalUnitPrice({ item, listPrice }) {
  const element = item?.to_PricingElement?.[0];
  // Number(null) and Number('') are 0, so an absent rate must be excluded before parsing.
  const rate = element && toNonEmptyString(element.ConditionRateValue) !== null
    ? normalizeNumber(element.ConditionRateValue, null)
    : null;

  if (!Number.isFinite(rate)) {
    return null;
  }

  const sentQuantity = toNonEmptyString(element.ConditionQuantity)
    ? normalizeNumber(element.ConditionQuantity, null)
    : null;
  const quantity = sentQuantity ?? normalizeNumber(listPrice?.conditionQuantity, null);

  if (!Number.isFinite(quantity) || quantity <= 0) {
    return null;
  }

  return rate / quantity;
}

// Lines of the quotation whose final unit price is strictly below `list * (1 - percent / 100)`.
//
//   items            the `to_Item` of the payload that was sent (aligned by index with lineItems)
//   lineItems        the HubSpot line items (only used for the product name)
//   listPrices       material -> { price, currency, conditionQuantity } from the price resolution
//   headerCurrency   TransactionCurrency of the quotation, used when an item does not carry one
//
// A line without a sent price, without a list price, with a list price in another currency, or
// with a non-positive list price is skipped: there is nothing comparable to warn about.
export function findPriceFloorViolations({
  items,
  lineItems,
  listPrices,
  maxDiscountPercent,
  headerCurrency = null,
  adjustListPrice = null,
}) {
  const violations = [];
  const list = Array.isArray(items) ? items : [];

  list.forEach((item, index) => {
    const material = toNonEmptyString(item?.Material);
    const rawListPrice = material ? listPrices?.[material] : null;

    if (!rawListPrice) {
      return;
    }

    const lineCurrency = (toNonEmptyString(item?.to_PricingElement?.[0]?.ConditionCurrency)
      ?? toNonEmptyString(headerCurrency))?.toUpperCase() ?? null;
    // Optional hook (quantity tier, currency conversion): it returns the list price to compare
    // against, or null when this line cannot be compared. Without it the list price is used as is.
    const listPrice = typeof adjustListPrice === 'function'
      ? adjustListPrice({ listPrice: rawListPrice, item, lineCurrency, material })
      : rawListPrice;
    const listUnitPrice = listPrice ? normalizeNumber(listPrice.price, null) : null;

    if (!Number.isFinite(listUnitPrice) || listUnitPrice <= 0) {
      return;
    }

    const listCurrency = toNonEmptyString(listPrice.currency)?.toUpperCase() ?? null;

    if (!lineCurrency || lineCurrency !== listCurrency) {
      return;
    }

    const finalUnitPrice = readFinalUnitPrice({ item, listPrice });

    if (finalUnitPrice === null) {
      return;
    }

    const priceScaled = toScaled(finalUnitPrice);
    const minimumScaled = toScaled(listUnitPrice * ((100 - maxDiscountPercent) / 100));

    if (priceScaled >= minimumScaled) {
      return;
    }

    const lineItem = Array.isArray(lineItems) ? lineItems[index] : null;

    violations.push({
      product: toNonEmptyString(lineItem?.name) ?? material,
      material,
      currency: lineCurrency,
      priceScaled,
      minimumScaled,
      differenceScaled: minimumScaled - priceScaled,
    });
  });

  return violations;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// What the audit keeps for each offending line (no HTML, plain decimals).
export function describeViolationForAudit(violation) {
  return {
    material: violation.material,
    currency: violation.currency,
    price: formatScaled(violation.priceScaled).replace(/,/g, ''),
    minimum: formatScaled(violation.minimumScaled).replace(/,/g, ''),
    difference: formatScaled(violation.differenceScaled).replace(/,/g, ''),
  };
}

// Seller-facing text (Spanish, HTML paragraphs like the other deal notes). One note, one paragraph
// per offending line. No internal codes: no condition type, no price list, no sales organization.
export function buildPriceFloorNoticeBody({ quotationNumber, violations, maxDiscountPercent }) {
  const number = toNonEmptyString(quotationNumber);
  const created = number
    ? `La cotización sí se creó en SAP (número ${escapeHtml(number)}).`
    : 'La cotización sí se creó en SAP.';
  const plural = violations.length > 1;
  const paragraphs = [
    `<p><strong>Aviso de precio mínimo:</strong> ${plural ? 'hay productos' : 'hay un producto'} de esta cotización `
      + `con un precio por debajo del mínimo permitido. ${created}</p>`,
    `<p>El mínimo es el precio de lista menos el ${escapeHtml(maxDiscountPercent)}% de descuento máximo. `
      + 'Los precios son por unidad.</p>',
  ];

  for (const violation of violations) {
    paragraphs.push(
      `<p>Producto: ${escapeHtml(violation.product)} | `
        + `Precio: ${formatMoney(violation.currency, violation.priceScaled)} | `
        + `Mínimo: ${formatMoney(violation.currency, violation.minimumScaled)} | `
        + `Diferencia: ${formatMoney(violation.currency, violation.differenceScaled)}</p>`
    );
  }

  paragraphs.push('<p>Revisa estos precios antes de enviar la cotización al cliente.</p>');

  return paragraphs.join('');
}

export default {
  normalizeMaxDiscountPercent,
  resolveMaxDiscountPercent,
  findPriceFloorViolations,
  describeViolationForAudit,
  buildPriceFloorNoticeBody,
};
