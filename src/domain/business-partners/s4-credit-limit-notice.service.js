import { toNonEmptyString } from '#shared/utils/string.utils.js';

// Credit limit notice (opt-in per tenant, see `creditLimitNotice` in the s4SalesDocument config).
// After a quotation is created, the amount is compared with the customer's AVAILABLE credit and a
// warning note is left on the deal when it is exceeded. It never blocks anything.
//
// Everything here is pure. Amounts are compared as integer cents so float noise (0.1 + 0.2) can
// never turn an "exactly equal" into a warning.
//
//   available = CreditLimitAmount - StaticCreditExposureAmount - DynamicCreditExposureAmount
//
// The amount compared is the quotation's TotalNetAmount, SAP's NET value (before tax). It was
// verified only on a zero-tax quotation, so on a taxed one the real total is higher than what is
// compared here; the note says "sin impuestos" so the seller is never told it includes tax.

const PLAIN_DECIMAL = /^[+-]?\d+(\.\d+)?$/;
const ODATA_V2_DATE = /^\/Date\((-?\d+)\)\/$/;
const ISO_DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/;

// Integer cents from a decimal string or number. The exponent trick ("1.005e2") parses the decimal
// text exactly instead of multiplying a float. Null for anything that is not a finite number.
export function toCents(value) {
  let text;

  if (typeof value === 'number') {
    text = Number.isFinite(value) ? String(value) : '';
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    return null;
  }

  if (text === '') {
    return null;
  }

  if (PLAIN_DECIMAL.test(text)) {
    return Math.round(Number(`${text}e2`));
  }

  const number = Number(text);

  return Number.isFinite(number) ? Math.round(number * 100) : null;
}

// "1,234.50" style, always two decimals, built from integer cents.
export function formatCents(cents) {
  const sign = cents < 0 ? '-' : '';
  const absolute = Math.abs(cents);
  const whole = String(Math.trunc(absolute / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  return `${sign}${whole}.${String(absolute % 100).padStart(2, '0')}`;
}

function formatMoney(currency, cents) {
  return `${currency} ${formatCents(cents)}`;
}

// Plain decimal string with two decimals, for the audit (no thousands separator).
export function centsToDecimalString(cents) {
  return formatCents(cents).replace(/,/g, '');
}

// One CreditExposure row per customer + segment. An empty list means the customer has no credit
// account in that segment. More than one row is not expected; it is reported, never summed.
export function readCreditExposureFigures(rows) {
  const list = Array.isArray(rows) ? rows : [];

  if (list.length === 0) {
    return { outcome: 'no_credit_account' };
  }

  if (list.length > 1) {
    return { outcome: 'ambiguous_exposure', rows: list.length };
  }

  const row = list[0] ?? {};
  const currency = toNonEmptyString(row.CreditSegmentCurrency)?.toUpperCase() ?? null;
  const limitCents = toCents(row.CreditLimitAmount);
  const staticCents = toCents(row.StaticCreditExposureAmount);
  const dynamicCents = toCents(row.DynamicCreditExposureAmount);

  if (!currency || limitCents === null || staticCents === null || dynamicCents === null) {
    return { outcome: 'invalid_exposure' };
  }

  return {
    outcome: 'ok',
    currency,
    limitCents,
    usedCents: staticCents + dynamicCents,
    availableCents: limitCents - staticCents - dynamicCents,
  };
}

function readEffectiveDate(value) {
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

// `figures` comes from readCreditExposureFigures (outcome 'ok'). `rate` is required when the
// document currency differs from the segment currency. Warns only when the amount is positive and
// strictly above the available credit (exactly equal does not warn; a zero limit does).
export function evaluateCreditLimit({ figures, amountCents, currency, rate }) {
  const converted = currency !== figures.currency;
  const amountInSegmentCents = converted ? Math.round(amountCents / rate) : amountCents;

  return {
    exceeds: amountInSegmentCents > 0 && amountInSegmentCents > figures.availableCents,
    converted,
    amountInSegmentCents,
    excessCents: amountInSegmentCents - figures.availableCents,
  };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatRate(rate) {
  return rate.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 6 });
}

// Seller-facing text (Spanish, HTML paragraphs like the other deal notes). No internal codes: no
// credit segment, no rate type, no entity names.
export function buildCreditLimitNoticeBody({
  quotationNumber,
  figures,
  amountCents,
  currency,
  evaluation,
  exchangeRate = null,
}) {
  const segmentCurrency = figures.currency;
  const number = toNonEmptyString(quotationNumber);
  const created = number
    ? `La cotización sí se creó en SAP (número ${escapeHtml(number)}).`
    : 'La cotización sí se creó en SAP.';
  const paragraphs = [
    '<p><strong>Aviso de crédito:</strong> el monto de esta cotización supera el crédito disponible del cliente. '
      + `${created}</p>`,
    `<p>Monto de la cotización (sin impuestos): ${formatMoney(segmentCurrency, evaluation.amountInSegmentCents)}</p>`,
  ];

  if (evaluation.converted && exchangeRate) {
    const since = exchangeRate.date ? `, vigente al ${exchangeRate.date}` : '';

    paragraphs.push(
      `<p>El monto original es ${formatMoney(currency, amountCents)}; se convirtió a ${segmentCurrency} `
        + `con la tasa de SAP de ${formatRate(exchangeRate.rate)} ${currency} por 1 ${segmentCurrency}${since}.</p>`
    );
  }

  paragraphs.push(
    `<p>Límite de crédito: ${formatMoney(segmentCurrency, figures.limitCents)}</p>`,
    `<p>Crédito usado: ${formatMoney(segmentCurrency, figures.usedCents)}</p>`,
    `<p>Crédito disponible: ${formatMoney(segmentCurrency, figures.availableCents)}</p>`,
    `<p>Se pasa por: ${formatMoney(segmentCurrency, evaluation.excessCents)}</p>`,
    '<p>Consulta con cuentas por cobrar antes de continuar con este cliente.</p>'
  );

  return paragraphs.join('');
}

export default {
  toCents,
  formatCents,
  centsToDecimalString,
  readCreditExposureFigures,
  parseExchangeRate,
  evaluateCreditLimit,
  buildCreditLimitNoticeBody,
};
