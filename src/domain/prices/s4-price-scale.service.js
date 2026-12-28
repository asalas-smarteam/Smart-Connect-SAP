import { normalizeNumber, toNonEmptyString } from '#shared/utils/string.utils.js';

// Price by quantity scale (`s4PriceList.quantityScales`). Pure functions, no I/O.
//
// What is VERIFIED about the SAP data (read-only reads on a quality system): of the records that
// have scale rows, all have PricingScaleType 'A', PricingScaleBasis 'C', one unit shared by the
// header and every row, scale amounts of zero with no scale currency, and a rate per row. The
// official meaning of the letters is NOT confirmed by documentation: 'A' is assumed "from-scale"
// (standard SAP) and 'C' is assumed to be a quantity scale because the rows hold quantities and
// units and no amounts. So acceptance is decided on the row SHAPE plus the letters seen, and
// anything else falls back to the record's own header price. These constants are the single
// place to change if SAP documentation proves otherwise.
export const ACCEPTED_SCALE_TYPE = 'A';
export const ACCEPTED_SCALE_BASIS = 'C';

// Reason codes logged (and returned in the audit) for each outcome.
export const SCALE_REASONS = Object.freeze({
  APPLIED: 'tier_applied',
  BELOW_FIRST_TIER: 'below_first_tier',
  NO_SCALE: 'no_scale',
  HEADER_MISSING: 'scale_header_missing',
  TYPE_UNSUPPORTED: 'scale_type_unsupported',
  BASIS_UNSUPPORTED: 'scale_basis_unsupported',
  VALUE_SCALE: 'scale_value_based',
  UNIT_MISMATCH: 'scale_unit_mismatch',
  CURRENCY_MISMATCH: 'scale_currency_mismatch',
  INVALID_ROW: 'scale_invalid_row',
  NOT_INCREASING: 'scale_thresholds_not_increasing',
  READ_FAILED: 'scale_read_failed',
  RECORD_NOT_FOUND: 'scale_record_not_found',
});

function isZeroOrEmpty(value) {
  const text = String(value ?? '').trim();

  return text === '' || Number(text) === 0;
}

function fail(reason) {
  return { tiers: null, reason };
}

// `scale` is what S4PriceListClient.fetchScale returns:
// { pricingScaleType, pricingScaleBasis, scaleQuantityUnit, conditionCurrency, rows: [...] }.
// `recordUnit` / `recordCurrency` are the unit and currency of the condition record the price comes
// from: the scale is only usable when it is expressed in the same unit (no unit conversion here).
// Returns { tiers: [{ quantity, rate, line }] sorted ascending, unit } or { tiers: null, reason }.
export function evaluateQuantityScale({ scale, recordUnit = null, recordCurrency = null } = {}) {
  if (!scale) {
    return fail(SCALE_REASONS.HEADER_MISSING);
  }

  const rows = Array.isArray(scale.rows) ? scale.rows : [];

  // The normal case: almost every record has no scale at all.
  if (!toNonEmptyString(scale.pricingScaleBasis) && rows.length === 0) {
    return fail(SCALE_REASONS.NO_SCALE);
  }

  if (toNonEmptyString(scale.pricingScaleType) !== ACCEPTED_SCALE_TYPE) {
    return fail(SCALE_REASONS.TYPE_UNSUPPORTED);
  }

  if (toNonEmptyString(scale.pricingScaleBasis) !== ACCEPTED_SCALE_BASIS) {
    return fail(SCALE_REASONS.BASIS_UNSUPPORTED);
  }

  if (rows.length === 0) {
    return fail(SCALE_REASONS.NO_SCALE);
  }

  if (rows.some((row) => !isZeroOrEmpty(row?.scaleAmount) || toNonEmptyString(row?.scaleAmountCurrency))) {
    return fail(SCALE_REASONS.VALUE_SCALE);
  }

  const headerUnit = toNonEmptyString(scale.scaleQuantityUnit);
  const wantedUnit = toNonEmptyString(recordUnit);

  if (!headerUnit || !wantedUnit || headerUnit !== wantedUnit
    || rows.some((row) => toNonEmptyString(row?.scaleQuantityUnit) !== headerUnit)) {
    return fail(SCALE_REASONS.UNIT_MISMATCH);
  }

  const headerCurrency = toNonEmptyString(scale.conditionCurrency);
  const wantedCurrency = toNonEmptyString(recordCurrency);

  if (wantedCurrency && headerCurrency && wantedCurrency !== headerCurrency) {
    return fail(SCALE_REASONS.CURRENCY_MISMATCH);
  }

  // Tiers of two different condition sequences would be mixed into one scale: not a shape we know.
  if (new Set(rows.map((row) => toNonEmptyString(row?.sequentialNumber) ?? '')).size > 1) {
    return fail(SCALE_REASONS.INVALID_ROW);
  }

  const tiers = [];

  for (const row of rows) {
    const quantity = normalizeNumber(row?.scaleQuantity, null);
    const rate = normalizeNumber(row?.rateValue, null);
    const rowCurrency = toNonEmptyString(row?.conditionCurrency);

    if (quantity === null || !(quantity > 0) || rate === null || !(rate > 0)) {
      return fail(SCALE_REASONS.INVALID_ROW);
    }

    if (rowCurrency && wantedCurrency && rowCurrency !== wantedCurrency) {
      return fail(SCALE_REASONS.CURRENCY_MISMATCH);
    }

    tiers.push({ quantity, rate, line: toNonEmptyString(row?.scaleLine) });
  }

  // Scale line numbers are not contiguous (1, 4, 7 seen), so the order is the quantity, never the line.
  tiers.sort((a, b) => a.quantity - b.quantity);

  if (tiers.some((tier, index) => index > 0 && tier.quantity <= tiers[index - 1].quantity)) {
    return fail(SCALE_REASONS.NOT_INCREASING);
  }

  return { tiers, unit: headerUnit };
}

// "From" scale: the highest tier whose threshold is at or below the quantity; null below the first.
export function pickScaleTier({ tiers, quantity }) {
  const wanted = normalizeNumber(quantity, null);

  if (wanted === null || !Array.isArray(tiers)) {
    return null;
  }

  let picked = null;

  for (const tier of tiers) {
    if (tier.quantity <= wanted) {
      picked = tier;
    }
  }

  return picked;
}

// Replaces the price of an already resolved record with the tier price for `quantity`. The tier
// rate is, like the header rate, "per ConditionQuantity" of the record, so the unit price is
// rate / ConditionQuantity. The record, currency, source and unit are untouched.
// Always returns { resolved, reason, tier }: on any fallback `resolved` is the one passed in.
export function applyQuantityScale({
  resolved, candidate, scale, quantity,
}) {
  const evaluation = evaluateQuantityScale({
    scale,
    recordUnit: candidate?.conditionQuantityUnit,
    recordCurrency: candidate?.conditionCurrency,
  });

  if (!evaluation.tiers) {
    return { resolved, reason: evaluation.reason, tier: null };
  }

  const tier = pickScaleTier({ tiers: evaluation.tiers, quantity });

  if (!tier) {
    return { resolved, reason: SCALE_REASONS.BELOW_FIRST_TIER, tier: null };
  }

  const pricingQuantity = normalizeNumber(candidate?.conditionQuantity, 1);
  const divisor = pricingQuantity > 0 ? pricingQuantity : 1;

  return {
    resolved: { ...resolved, price: tier.rate / divisor },
    reason: SCALE_REASONS.APPLIED,
    tier: {
      thresholdQuantity: tier.quantity,
      unit: evaluation.unit,
      rate: tier.rate,
      conditionQuantity: divisor,
      unitPrice: tier.rate / divisor,
      conditionRecord: resolved?.conditionRecord ?? null,
    },
  };
}

export default applyQuantityScale;
