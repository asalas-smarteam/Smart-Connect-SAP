import { toNonEmptyString } from '#shared/utils/string.utils.js';

// Cuerpo de la nota que se deja en el negocio de HubSpot con el resultado de la valorización.
// Es el ÚNICO canal por el que el asesor se entera de por qué una línea quedó sin precio: el
// audit del WebhookEvent y el SyncLog viven en Mongo y no los ve nadie fuera de soporte.
//
// Puro a propósito (ni HubSpot ni Mongo acá): el texto es lo que hay que poder revisar sin
// levantar nada, y así el caso de uso no tiene que armar HTML.

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function describeSalesArea(salesArea) {
  return [
    salesArea?.salesOrganization,
    salesArea?.distributionChannel,
    salesArea?.division,
  ].map((part) => toNonEmptyString(part) ?? '-').join('/');
}

export function buildContextLine({ customer, salesArea, priceListType }) {
  const parts = [];

  if (toNonEmptyString(customer)) {
    parts.push(`Cliente SAP: ${escapeHtml(customer)}`);
  }

  if (salesArea) {
    parts.push(`Área de ventas: ${escapeHtml(describeSalesArea(salesArea))}`);
  }

  if (toNonEmptyString(priceListType)) {
    parts.push(`Lista de precios: ${escapeHtml(priceListType)}`);
  }

  if (parts.length === 0) {
    return '';
  }

  return `<p>${parts.join(' &middot; ')}</p>`;
}

// Áreas que el cliente SÍ tiene en SAP. Es lo único que le dice al asesor qué poner en el
// negocio, así que cuando no se pudieron leer se omite la frase entera en lugar de dejar un
// "las áreas son:" colgando.
export function buildCustomerSalesAreasLine(customerSalesAreas) {
  const described = (Array.isArray(customerSalesAreas) ? customerSalesAreas : [])
    .map((area) => {
      const org = toNonEmptyString(area?.salesOrganization);
      const channel = toNonEmptyString(area?.distributionChannel);

      if (!org || !channel) {
        return null;
      }

      const list = toNonEmptyString(area?.priceListType);
      return `${org}/${channel}${list ? ` (lista ${list})` : ''}`;
    })
    .filter(Boolean);

  if (described.length === 0) {
    return '';
  }

  return '<p>Las áreas de ventas que este cliente tiene en SAP son:'
    + ` ${escapeHtml(described.join(', '))}.</p>`;
}

// Cliente sin idsap: el asesor tiene que saber que el precio NO es el de un cliente de SAP sino
// el de la lista por defecto del área, y que se recalculará cuando el cliente exista.
export function buildNewCustomerLine({ salesArea, priceListType, fallbackPriceListType }) {
  const list = toNonEmptyString(priceListType);
  const area = salesArea ? ` del área de ventas ${escapeHtml(describeSalesArea(salesArea))}` : '';
  const fallback = toNonEmptyString(fallbackPriceListType);

  // Only set when the list was chosen on the HubSpot company.
  if (list && fallback) {
    return '<p>El cliente de este negocio todavía no tiene código SAP (cliente nuevo): los precios'
      + ` salen de la lista ${escapeHtml(list)}, elegida en la empresa. Un producto sin precio en esa`
      + ` lista usa la lista por defecto ${escapeHtml(fallback)}${area}.</p>`;
  }

  return '<p>El cliente de este negocio todavía no tiene código SAP (cliente nuevo): los precios'
    + ` salen de la lista de precios por defecto${list ? ` ${escapeHtml(list)}` : ''}${area}.</p>`;
}

function buildSkippedList(skippedLineItems) {
  const items = skippedLineItems
    .map((item) => {
      const code = toNonEmptyString(item?.itemCode);
      const reason = toNonEmptyString(item?.reason) ?? 'sin precio en SAP';
      const label = code ? `<strong>${escapeHtml(code)}</strong>` : 'Línea sin código de producto';
      return `<li>${label}: ${escapeHtml(reason)}</li>`;
    })
    .join('');

  return `<p>Estas líneas quedaron sin precio:</p><ul>${items}</ul>`;
}

/**
 * Devuelve el HTML de la nota, o `null` cuando no hay nada que contarle al asesor (todas las
 * líneas se valorizaron y no hubo error). Devolver null y no un texto vacío es a propósito: el
 * llamador usa eso para no crear una nota por cada corrida exitosa.
 */
export function buildLineItemPriceNoteBody({
  customer = null,
  salesArea = null,
  priceListType = null,
  updatedCount = 0,
  skippedLineItems = [],
  fatalErrorMessage = null,
  reasonCode = null,
  customerSalesAreas = [],
  fallbackPriceListType = null,
  newCustomer = false,
  manualPriceCount = 0,
  // Optional paragraph for the total-outage case (see stock-notice.service). Only the failure
  // branch uses it; absent, the note is exactly what it always was.
  stockUnavailableLine = null,
} = {}) {
  const skipped = Array.isArray(skippedLineItems) ? skippedLineItems : [];
  const fatal = toNonEmptyString(fatalErrorMessage);

  // Con cliente nuevo la nota se escribe SIEMPRE, también en la corrida exitosa: el asesor tiene
  // que enterarse de que el precio sale de la lista por defecto.
  if (!fatal && skipped.length === 0 && !newCustomer) {
    return null;
  }

  const context = buildContextLine({ customer, salesArea, priceListType });
  const newCustomerLine = newCustomer
    ? buildNewCustomerLine({ salesArea, priceListType, fallbackPriceListType })
    : '';

  // El negocio no trae organización o canal. Los precios NO se tocaron (sin área no se consultó
  // nada en SAP), así que la nota no puede afirmar nada sobre las líneas: sólo pide el campo.
  if (reasonCode === 'salesAreaMissing') {
    return '<p><strong>Precios de SAP: falta la organización de ventas</strong></p>'
      + context
      + '<p>Este negocio no tiene Organización o Canal de distribución. Completá los dos campos y'
      + ' volvé a guardar una línea para recalcular los precios.</p>'
      + '<p>Los precios de las líneas quedaron como estaban.</p>';
  }

  // El cliente no está registrado en el área que declara el negocio. Acá los precios SÍ se
  // pusieron en 0, y la nota tiene que decirlo junto con las áreas reales del cliente.
  if (reasonCode === 'salesAreaNotFound') {
    return '<p><strong>Precios de SAP: el cliente no está registrado en esta área de ventas</strong></p>'
      + context
      + buildCustomerSalesAreasLine(customerSalesAreas)
      + (manualPriceCount > 0
        ? `<p>${manualPriceCount} de las líneas conservan el precio escrito a mano. El resto quedó en 0.`
        : '<p>Los precios de las líneas se pusieron en 0.')
      + ' Corregí la organización de ventas del'
      + ' negocio, o pedí que se registre el cliente en esta área en SAP.</p>';
  }

  if (fatal) {
    return '<p><strong>Precios de SAP: no se pudieron actualizar</strong></p>'
      + context
      + `<p>Motivo: ${escapeHtml(fatal)}</p>`
      + newCustomerLine
      + (skipped.length > 0 ? buildSkippedList(skipped) : '')
      + '<p>Las líneas del negocio quedaron con el precio que ya tenían.</p>'
      + (toNonEmptyString(stockUnavailableLine) ? stockUnavailableLine : '');
  }

  if (skipped.length === 0) {
    return `<p><strong>Precios de SAP: cliente nuevo, lista ${
      toNonEmptyString(fallbackPriceListType) ? 'elegida en la empresa' : 'por defecto'
    }</strong></p>`
      + context
      + newCustomerLine;
  }

  return '<p><strong>Precios de SAP: actualización parcial</strong></p>'
    + context
    + `<p>${updatedCount} de ${updatedCount + skipped.length} líneas se actualizaron con el`
    + ' precio de SAP.</p>'
    + newCustomerLine
    + buildSkippedList(skipped);
}

export default { buildLineItemPriceNoteBody };
