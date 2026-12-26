// Optional seller-facing stock notices of the S/4 line item flow (autoStock mode). Both are opt-in
// per tenant, inside the `s4SelectedWarehouseStock` document next to `autoStock`:
//
//   stockNotices: {
//     noStock:     { enabled: true },  // INV-09: SAP answered and the product has no available stock
//     unavailable: { enabled: true },  // INV-10: the stock read failed (timeout, connection, 5xx)
//   }
//
// Each switch is on only with the literal boolean true. Pure on purpose: the texts are what has to be
// reviewable without starting anything, and the use case never builds HTML.
import { toNonEmptyString } from '#shared/utils/string.utils.js';

export const STOCK_NOTICE_KINDS = Object.freeze({
  noStock: 'noStock',
  unavailable: 'unavailable',
});

// A deal with many lines would otherwise get an endless product list in one note.
const MAX_LISTED_PRODUCTS = 15;

// Errors that mean "SAP did not answer", as raised by the HTTP client when there is no usable reply.
const NETWORK_ERROR_CODES = new Set([
  'ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN',
  'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ERR_NETWORK',
]);

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Raw `stockNotices` block -> `{ noStock, unavailable }` booleans, or null when both are off.
export function normalizeStockNoticesConfig(rawValue) {
  if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
    return null;
  }

  const noStock = rawValue.noStock?.enabled === true;
  const unavailable = rawValue.unavailable?.enabled === true;

  return noStock || unavailable ? { noStock, unavailable } : null;
}

// true when the error means that SAP did not answer: timeout, connection failure or a 5xx reply. A
// 4xx reply (bad filter, no authorization) and any non-HTTP error (a bug) are NOT "SAP is down":
// SAP did answer, or nothing went wrong on the SAP side, so the seller must not be told that.
export function isSapUnavailableError(error) {
  if (!error) {
    return false;
  }

  const status = Number(error?.response?.status);

  if (Number.isFinite(status) && status > 0) {
    return status >= 500;
  }

  if (typeof error.code === 'string' && NETWORK_ERROR_CODES.has(error.code)) {
    return true;
  }

  if (error.request && !error.response) {
    return true;
  }

  return /time(d)?\s?out/i.test(String(error.message ?? ''));
}

function normalizeProducts(products) {
  return [...new Set(
    (Array.isArray(products) ? products : []).map((product) => toNonEmptyString(product)).filter(Boolean)
  )].sort();
}

// Identity of a notice: same kind, same plant and same set of products = nothing changed.
export function buildStockNoticeSignature({ kind, plant, products }) {
  return `${kind}|${toNonEmptyString(plant)?.toUpperCase() ?? ''}|${normalizeProducts(products).join(',')}`;
}

function describeProducts(products) {
  const listed = products.slice(0, MAX_LISTED_PRODUCTS).map((product) => escapeHtml(product));
  const extra = products.length - listed.length;

  return `<strong>${listed.join('</strong>, <strong>')}</strong>${extra > 0 ? ` y ${extra} más` : ''}`;
}

/**
 * HTML of the note for the deal, or null when there is nothing to tell (no kind, no products). The
 * text is for the seller: no codes, no SAP wording. Two different headlines so the seller can tell
 * "there is no stock" from "the stock could not be checked".
 */
export function buildStockNoticeBody({ kind, plant, products }) {
  const list = normalizeProducts(products);
  const company = escapeHtml(toNonEmptyString(plant)?.toUpperCase() ?? '');

  if (list.length === 0 || !company) {
    return null;
  }

  const single = list.length === 1;
  const described = describeProducts(list);

  if (kind === STOCK_NOTICE_KINDS.noStock) {
    return '<p><strong>Inventario: sin stock disponible</strong></p>'
      + `<p>${single ? 'El producto' : 'Los productos'} ${described}`
      + ` ${single ? 'no tiene' : 'no tienen'} stock disponible en los almacenes permitidos de la sociedad ${company}.</p>`
      + `<p>El stock total de ${single ? 'esa línea' : 'esas líneas'} quedó en 0.</p>`;
  }

  if (kind === STOCK_NOTICE_KINDS.unavailable) {
    return '<p><strong>Inventario: no disponible por el momento</strong></p>'
      + `<p>No se pudo consultar el inventario de la sociedad ${company} en este momento.`
      + ` El stock que se muestra en ${single ? 'la línea' : 'las líneas'} de ${described}`
      + ' puede no estar al día.</p>'
      + '<p>Puedes seguir cotizando. Vuelve a guardar una línea más tarde para actualizar el stock.</p>';
  }

  return null;
}

// SAP down so completely that the PRICE read fails first: the stock is never reached. Instead of a
// second note, this paragraph completes the price failure note that already goes out (one note per
// event). Neutral Spanish (sellers in several countries): no voseo.
export function buildPriceOutageStockLine() {
  return '<p>SAP no respondió en este momento, por eso tampoco se pudo consultar el inventario.'
    + ' El stock que se muestra en las líneas puede no estar al día.'
    + ' Vuelve a guardar una línea más tarde para actualizar precios y stock.</p>';
}

// Identity of that outage notice, in the same record the stock notices use (no products: it covers
// the whole deal).
export function buildPriceOutageSignature(plant) {
  return buildStockNoticeSignature({ kind: STOCK_NOTICE_KINDS.unavailable, plant, products: [] });
}

export default {
  STOCK_NOTICE_KINDS,
  normalizeStockNoticesConfig,
  isSapUnavailableError,
  buildStockNoticeSignature,
  buildStockNoticeBody,
  buildPriceOutageStockLine,
  buildPriceOutageSignature,
};
