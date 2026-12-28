import { toNonEmptyString } from '#shared/utils/string.utils.js';
import {
  buildContextLine,
  buildCustomerSalesAreasLine,
  buildNewCustomerLine,
  escapeHtml,
} from '#domain/prices/lineItemPriceNote.service.js';
import {
  FAILURE_CATEGORIES,
  classifySkipReason,
  describePriceFailure,
  describeSkipReason,
  isRetryableFailure,
} from '#domain/prices/price-note-reasons.service.js';
import { formatAmount, formatMultiplier } from '#domain/currency/price-currency-conversion.service.js';

// The price note a seller reads, for tenants that turned `s4PriceList.sellerNotes` on. Same facts as
// `buildLineItemPriceNoteBody` (which stays untouched and is what every other tenant gets), with
// four differences: reasons in plain Spanish, no technical detail on a failure (host, address and
// internal error stay in the event audit), lines that share a reason in one row with their codes,
// and a `signature` so the same note is not written twice in a row.
//
// Pure on purpose, like its sibling: the text is what has to be reviewable without starting anything.

const MAX_LISTED_CODES = 20;

export const SELLER_NOTE_KINDS = Object.freeze({
  salesAreaMissing: 'salesAreaMissing',
  salesAreaNotFound: 'salesAreaNotFound',
  failure: 'failure',
  newCustomer: 'newCustomer',
  partial: 'partial',
  converted: 'converted',
});

function groupSkippedLineItems(skippedLineItems) {
  const groups = new Map();

  for (const item of skippedLineItems) {
    const classification = classifySkipReason(item?.reason);
    const key = [classification.key, classification.currency ?? '', classification.dealCurrency ?? ''].join('|');
    const group = groups.get(key) ?? { classification, codes: [], unnamed: 0 };
    const code = toNonEmptyString(item?.itemCode);

    if (!code) {
      group.unnamed += 1;
    } else if (!group.codes.includes(code)) {
      group.codes.push(code);
    }

    groups.set(key, group);
  }

  return [...groups.entries()].map(([key, group]) => ({ key, ...group }));
}

function renderGroup(group) {
  const listed = group.codes.slice(0, MAX_LISTED_CODES).map((code) => `<strong>${escapeHtml(code)}</strong>`);
  const extra = group.codes.length - listed.length;
  const labels = [...listed];

  if (extra > 0) {
    labels.push(`${extra} más`);
  }

  if (group.unnamed > 0) {
    labels.push(group.unnamed === 1 ? '1 línea sin código de producto' : `${group.unnamed} líneas sin código de producto`);
  }

  const plural = group.codes.length + group.unnamed > 1;

  return `<li>${labels.join(', ')}: ${escapeHtml(describeSkipReason(group.classification, { plural }))}</li>`;
}

function buildGroupedSkippedList(groups) {
  return `<p>Estas líneas quedaron sin precio:</p><ul>${groups.map(renderGroup).join('')}</ul>`;
}

// Lines whose price was converted to the deal currency (`s4PriceList.currencyConversion`), grouped
// by currency pair and rate: every group states its rate and date once, then lists its lines.
function groupConvertedLineItems(convertedLineItems) {
  const groups = new Map();

  for (const item of convertedLineItems) {
    const key = [item.fromCurrency, item.toCurrency, item.multiplier, item.rateDate ?? ''].join('|');
    const group = groups.get(key) ?? {
      fromCurrency: item.fromCurrency,
      toCurrency: item.toCurrency,
      multiplier: item.multiplier,
      rateDate: item.rateDate ?? null,
      lines: [],
    };

    group.lines.push(item);
    groups.set(key, group);
  }

  return [...groups.values()];
}

function renderConvertedGroup(group) {
  const plural = group.lines.length > 1;
  const since = group.rateDate ? `, vigente al ${escapeHtml(group.rateDate)}` : '';
  const intro = plural
    ? `Los precios de SAP de estos productos están en ${group.fromCurrency} y el negocio está en`
      + ` ${group.toCurrency}, así que se convirtieron`
    : `El precio de SAP de este producto está en ${group.fromCurrency} y el negocio está en`
      + ` ${group.toCurrency}, así que se convirtió`;
  const listed = group.lines.slice(0, MAX_LISTED_CODES).map((line) => `<li><strong>${escapeHtml(line.itemCode)}</strong>:`
    + ` precio unitario original ${group.fromCurrency} ${formatAmount(line.originalPrice)},`
    + ` convertido ${group.toCurrency} ${formatAmount(line.convertedPrice)}</li>`);
  const extra = group.lines.length - listed.length;

  if (extra > 0) {
    listed.push(`<li>${extra} más</li>`);
  }

  return `<p>${intro} con la tasa de cambio de SAP: 1 ${group.fromCurrency} = `
    + `${formatMultiplier(group.multiplier)} ${group.toCurrency}${since}.</p>`
    + `<ul>${listed.join('')}</ul>`;
}

function buildConvertedSection(groups) {
  return groups.map(renderConvertedGroup).join('');
}

function describeConvertedForSignature(groups) {
  return groups.map((group) => [
    group.fromCurrency,
    group.toCurrency,
    group.multiplier,
    group.rateDate ?? '',
    group.lines
      .map((line) => [line.itemCode, line.originalPrice, line.convertedPrice])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ]);
}

function describeAreaForSignature(salesArea) {
  return salesArea
    ? [salesArea.salesOrganization, salesArea.distributionChannel, salesArea.division]
      .map((part) => toNonEmptyString(part) ?? '-').join('/')
    : '';
}

function describeCustomerAreasForSignature(customerSalesAreas) {
  return (Array.isArray(customerSalesAreas) ? customerSalesAreas : [])
    .map((area) => [area?.salesOrganization, area?.distributionChannel, area?.priceListType]
      .map((part) => toNonEmptyString(part) ?? '-').join('/'))
    .sort();
}

/**
 * Returns `{ body, signature, kind }`, or `null` when there is nothing to tell (every line priced,
 * no error, not a new customer): the caller then records an empty signature, which is what lets a
 * problem that was solved and came back be written again.
 *
 * The signature is the facts the text is built from, so two notes with the same signature read the
 * same: kind, customer, sales area, price list, which lines have no price and why (or why the run
 * failed), how many were updated, and whether the inventory paragraph is attached.
 */
export function buildSellerPriceNote({
  customer = null,
  salesArea = null,
  priceListType = null,
  updatedCount = 0,
  skippedLineItems = [],
  fatalErrorMessage = null,
  failureCategory = null,
  reasonCode = null,
  customerSalesAreas = [],
  fallbackPriceListType = null,
  newCustomer = false,
  manualPriceCount = 0,
  stockUnavailableLine = null,
  convertedLineItems = [],
} = {}) {
  const skipped = Array.isArray(skippedLineItems) ? skippedLineItems : [];
  const fatal = toNonEmptyString(fatalErrorMessage);
  const convertedGroups = groupConvertedLineItems(Array.isArray(convertedLineItems) ? convertedLineItems : []);

  if (!fatal && skipped.length === 0 && !newCustomer && convertedGroups.length === 0) {
    return null;
  }

  const context = buildContextLine({ customer, salesArea, priceListType });
  const stockLine = toNonEmptyString(stockUnavailableLine) ? stockUnavailableLine : '';
  const groups = groupSkippedLineItems(skipped);
  const common = [
    toNonEmptyString(customer) ?? '',
    describeAreaForSignature(salesArea),
    toNonEmptyString(priceListType) ?? '',
    newCustomer ? 1 : 0,
  ];
  // Only present when something was converted, so the signature of every other note is unchanged.
  const convertedFacts = convertedGroups.length > 0 ? [describeConvertedForSignature(convertedGroups)] : [];
  const sign = (kind, ...facts) => JSON.stringify([kind, ...common, ...facts]);

  if (reasonCode === 'salesAreaMissing') {
    return {
      kind: SELLER_NOTE_KINDS.salesAreaMissing,
      signature: sign(SELLER_NOTE_KINDS.salesAreaMissing),
      body: '<p><strong>Precios de SAP: falta la organización de ventas</strong></p>'
        + context
        + '<p>Este negocio no tiene Organización o Canal de distribución. Completa los dos campos y'
        + ' vuelve a guardar una línea para recalcular los precios.</p>'
        + '<p>Los precios de las líneas quedaron como estaban.</p>',
    };
  }

  if (reasonCode === 'salesAreaNotFound') {
    return {
      kind: SELLER_NOTE_KINDS.salesAreaNotFound,
      signature: sign(
        SELLER_NOTE_KINDS.salesAreaNotFound,
        manualPriceCount,
        describeCustomerAreasForSignature(customerSalesAreas)
      ),
      body: '<p><strong>Precios de SAP: el cliente no está registrado en esta área de ventas</strong></p>'
        + context
        + buildCustomerSalesAreasLine(customerSalesAreas)
        + (manualPriceCount > 0
          ? `<p>${manualPriceCount} de las líneas conservan el precio escrito a mano. El resto quedó en 0.`
          : '<p>Los precios de las líneas se pusieron en 0.')
        + ' Corrige la organización de ventas del'
        + ' negocio, o pide que se registre el cliente en esta área en SAP.</p>',
    };
  }

  const newCustomerLine = newCustomer
    ? buildNewCustomerLine({ salesArea, priceListType, fallbackPriceListType })
    : '';
  const skippedSignature = groups.map((group) => [group.key, [...group.codes].sort(), group.unnamed]);

  if (fatal) {
    const category = failureCategory ?? FAILURE_CATEGORIES.generic;

    return {
      kind: SELLER_NOTE_KINDS.failure,
      signature: sign(SELLER_NOTE_KINDS.failure, category, skippedSignature, stockLine ? 1 : 0),
      body: '<p><strong>Precios de SAP: no se pudieron actualizar</strong></p>'
        + context
        + `<p>Motivo: ${escapeHtml(describePriceFailure(category))}</p>`
        + newCustomerLine
        + (groups.length > 0 ? buildGroupedSkippedList(groups) : '')
        + '<p>Las líneas del negocio quedaron con el precio que ya tenían.</p>'
        + (isRetryableFailure(category) && !stockLine
          ? '<p>Vuelve a guardar una línea más tarde para intentarlo de nuevo.</p>'
          : '')
        + stockLine,
    };
  }

  const convertedSection = buildConvertedSection(convertedGroups);

  if (skipped.length === 0 && !newCustomer) {
    return {
      kind: SELLER_NOTE_KINDS.converted,
      signature: sign(SELLER_NOTE_KINDS.converted, ...convertedFacts),
      body: '<p><strong>Precios de SAP: convertidos a la moneda del negocio</strong></p>'
        + context
        + convertedSection,
    };
  }

  if (skipped.length === 0) {
    return {
      kind: SELLER_NOTE_KINDS.newCustomer,
      signature: sign(SELLER_NOTE_KINDS.newCustomer, toNonEmptyString(fallbackPriceListType) ?? '', ...convertedFacts),
      body: `<p><strong>Precios de SAP: cliente nuevo, lista ${
        toNonEmptyString(fallbackPriceListType) ? 'elegida en la empresa' : 'por defecto'
      }</strong></p>`
        + context
        + newCustomerLine
        + convertedSection,
    };
  }

  return {
    kind: SELLER_NOTE_KINDS.partial,
    signature: sign(SELLER_NOTE_KINDS.partial, updatedCount, skippedSignature, ...convertedFacts),
    body: '<p><strong>Precios de SAP: actualización parcial</strong></p>'
      + context
      + `<p>${updatedCount} de ${updatedCount + skipped.length} líneas se actualizaron con el`
      + ' precio de SAP.</p>'
      + newCustomerLine
      + buildGroupedSkippedList(groups)
      + convertedSection,
  };
}

export default { buildSellerPriceNote, SELLER_NOTE_KINDS };
