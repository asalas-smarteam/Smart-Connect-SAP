import { mapHubspotToSapFields } from './order-builder.service.js';
import { localDayIn } from './s4-local-day.service.js';
import { expandS4ODataKeys } from '#domain/sap/s4-odata-payload.service.js';
import { parseS4WarehouseCode } from '#domain/warehouses/strategies/s4-plant-storage-location.strategy.js';
import { PermanentWebhookError } from '#shared/errors/index.js';
import { normalizeNumber, toNonEmptyString } from '#shared/utils/string.utils.js';

// Lista propia de S/4: NO se reusa RESERVED_HEADER_FIELDS de order-builder.service.js, que
// nombra campos de B1 (CardCode, DocumentLines, PaymentGroupCode) y no significa nada acá.
export const S4_RESERVED_HEADER_FIELDS = new Set([
  'SoldToParty',
  'SalesQuotation',
  'to_Item',
  'to_Partner',
  'to_PricingElement',
]);

export const S4_RESERVED_LINE_FIELDS = new Set([
  'SalesQuotationItem',
  'Material',
  'RequestedQuantity',
  'to_PricingElement',
  // Mismo motivo que WarehouseCode en RESERVED_LINE_FIELDS de order-builder.service.js (B1):
  // Plant lo resuelve resolveS4Plant traduciendo la bodega de HubSpot (fieldsWareHouseHS), no
  // un mapeo crudo. Sin reservarlo, un lineMapping con sourceField 'Plant' se derramaba dentro
  // del ítem y sobrevivía tal cual cuando resolveS4Plant no lograba resolver el centro (warn +
  // omitir), colando un value de HubSpot sin traducir donde SAP espera un código de centro.
  'Plant',
]);

function pickUnreserved(mappedFields, reserved) {
  const fields = {};

  for (const [field, value] of Object.entries(mappedFields || {})) {
    // Solo el primer segmento se compara: un mapeo `to_Item.Foo` tiene que quedar fuera igual
    // que `to_Item` pelado, o se cuela por debajo de la reserva.
    if (reserved.has(field.split('.')[0])) {
      continue;
    }
    fields[field] = value;
  }

  return fields;
}

// Precedencia mapeo del negocio -> default de configuración, en UN solo lugar. Antes esta
// misma decisión estaba escrita dos veces (con `??` en el caso de uso al armar el área de
// ventas y con `||` acá), y coincidían solo por casualidad: `??` deja pasar la cadena vacía
// que `||` descarta.
export function resolveS4HeaderFieldValue(mappedDealFields, configValue, sapField) {
  return toNonEmptyString(mappedDealFields?.[sapField]) || toNonEmptyString(configValue);
}

// Configured quotation type when the deal mapping did not bring one. With the optional
// `quotationTypeBySalesArea` table it is looked up by the sales area of the deal, most specific
// first: "ORG/CHANNEL", then "CHANNEL", and finally the single `quotationType`. Without the table
// (or without a match) the result is `quotationType`, exactly as before the table existed. The
// organization and the channel are resolved like the header does: deal mapping first, then config.
function resolveS4QuotationTypeDefault({ mappedDealFields, salesDocumentConfig }) {
  const table = salesDocumentConfig?.quotationTypeBySalesArea;

  if (table && typeof table === 'object') {
    const organization = resolveS4HeaderFieldValue(
      mappedDealFields, salesDocumentConfig?.salesOrganization, 'SalesOrganization'
    )?.toUpperCase();
    const channel = resolveS4HeaderFieldValue(
      mappedDealFields, salesDocumentConfig?.distributionChannel, 'DistributionChannel'
    );
    const byArea = organization && channel ? table[`${organization}/${channel}`] : null;
    const byChannel = channel ? table[channel] : null;

    return toNonEmptyString(byArea) || toNonEmptyString(byChannel) || salesDocumentConfig?.quotationType;
  }

  return salesDocumentConfig?.quotationType;
}

// S/4 exige estos cuatro en toda oferta. La clave de configuración va al lado del campo de SAP
// porque el caso de uso valida los cuatro ANTES de dar de alta al cliente y necesita la misma
// tabla.
export const S4_REQUIRED_HEADER_FIELDS = Object.freeze([
  { sapField: 'SalesQuotationType', configKey: 'quotationType' },
  { sapField: 'SalesOrganization', configKey: 'salesOrganization' },
  { sapField: 'DistributionChannel', configKey: 'distributionChannel' },
  { sapField: 'OrganizationDivision', configKey: 'division' },
]);

// Se resuelven mapeo -> default -> error, y el error NOMBRA el campo: sin eso el rechazo del
// gateway llega como un texto genérico que no dice cuál de los cuatro faltaba.
//
// Se exporta para que el caso de uso lo llame antes de resolver al cliente: la clase de
// documento solo se validaba acá, en el builder, que corre DESPUÉS del alta, así que a un
// tenant al que solo le faltara ese dato le quedaba un BusinessPartner huérfano en el maestro
// de clientes de SAP por cada intento (y el error es permanente, no hay reintento que lo
// limpie). Validar es una sola función, no una comprobación duplicada en dos capas.
export function resolveS4RequiredHeaderFields({ mappedDealFields, salesDocumentConfig }) {
  const resolved = {};

  for (const { sapField, configKey } of S4_REQUIRED_HEADER_FIELDS) {
    const configValue = sapField === 'SalesQuotationType'
      ? resolveS4QuotationTypeDefault({ mappedDealFields, salesDocumentConfig })
      : salesDocumentConfig?.[configKey];
    const value = resolveS4HeaderFieldValue(mappedDealFields, configValue, sapField);

    if (!value) {
      throw new PermanentWebhookError(
        `${sapField} es requerido para crear la oferta en S/4: no vino en el mapeo deal/orders-quotations ni en la configuración s4SalesDocument`
      );
    }

    resolved[sapField] = value;
  }

  return resolved;
}

// La propiedad `warehouses` del line item trae el VALUE de HubSpot (p.ej. 'mqgt_0008_stock'),
// no el código de SAP. fieldsWareHouseHS es la tabla que traduce value -> valueSAP, y de ahí
// parseS4WarehouseCode saca el centro.
export function resolveS4Plant({ lineItem, warehouseFields = [], logger = null }) {
  const warehouseValue = toNonEmptyString(lineItem?.warehouses);

  if (!warehouseValue) {
    return null;
  }

  const entry = (Array.isArray(warehouseFields) ? warehouseFields : []).find(
    (candidate) => toNonEmptyString(candidate?.value) === warehouseValue
  );

  const parsed = entry ? parseS4WarehouseCode(entry.valueSAP) : null;

  if (!parsed?.plant) {
    logger?.warn?.({
      msg: 'Posición sin Plant: la bodega de HubSpot no está en fieldsWareHouseHS o su valueSAP es inválido',
      warehouseValue,
      valueSAP: entry?.valueSAP ?? null,
    });
    return null;
  }

  return parsed.plant;
}

// The material the builder sends for a line item. One place, so the unit lookup that runs before the
// payload is built asks SAP about exactly the materials the items will carry.
function resolveS4Material(mappedProduct, lineItem) {
  return toNonEmptyString(mappedProduct?.ItemCode || lineItem?.hs_sku);
}

// Unique materials of the line items, in order. Lines without a material are skipped here: the item
// builder is the one that rejects them.
export function collectS4Materials({ lineItems, productMappings, logger }) {
  const materials = [];

  for (const lineItem of Array.isArray(lineItems) ? lineItems : []) {
    const material = resolveS4Material(mapHubspotToSapFields(lineItem, productMappings, { logger }), lineItem);

    if (material && !materials.includes(material)) {
      materials.push(material);
    }
  }

  return materials;
}

// One quotation item from one HubSpot line item. Shared by the creation payload and by the edit
// flow (new lines added to an existing quotation), so both numbers and prices are built the same
// way. `lineNum` is the numeric item number (10, 20, ...); it is padded to the six digits S/4 expects.
export function buildS4QuotationItem({
  lineItem,
  lineNum,
  productMappings,
  lineMappings,
  warehouseFields,
  priceConditionType,
  transactionCurrency,
  // Opt-in units (s4SalesDocument.priceUnit / quantityUnit). `unitsByMaterial` maps a material to the
  // unit of its ZPR0 condition record; a material without a unit is sent exactly as before.
  unitOptions = null,
  unitsByMaterial = null,
  logger,
}) {
  const mappedProduct = mapHubspotToSapFields(lineItem, productMappings, { logger });
  const material = resolveS4Material(mappedProduct, lineItem);
  const quantity = normalizeNumber(mappedProduct?.Quantity ?? lineItem?.quantity, 1);

  if (!material) {
    throw new PermanentWebhookError('Material/hs_sku es requerido en el mapeo de line_items');
  }

  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new PermanentWebhookError(`Cantidad inválida para el material ${material}`);
  }

  const mappedLine = pickUnreserved(
    mapHubspotToSapFields(lineItem, lineMappings, { logger }),
    S4_RESERVED_LINE_FIELDS
  );

  const item = {
    ...expandS4ODataKeys(mappedLine, { logger }),
    SalesQuotationItem: String(lineNum).padStart(6, '0'),
    Material: material,
    // Gateway OData v2 quiere los Edm.Decimal como string; un number se serializa sin
    // decimales y SAP lo rechaza o lo trunca.
    RequestedQuantity: String(quantity),
  };

  const plant = resolveS4Plant({ lineItem, warehouseFields, logger });
  if (plant) {
    item.Plant = plant;
  }

  const unit = toNonEmptyString(unitsByMaterial?.[material]);
  if (unit && unitOptions?.quantityUnit === true) {
    item.RequestedQuantityUnit = unit;
  }

  if (priceConditionType) {
    const unitPrice = normalizeNumber(lineItem?.hs_effective_unit_price ?? lineItem?.price, null);

    if (Number.isFinite(unitPrice)) {
      item.to_PricingElement = [{
        ConditionType: priceConditionType,
        ConditionRateValue: String(unitPrice),
        ...(transactionCurrency ? { ConditionCurrency: transactionCurrency } : {}),
        // The rate is per ONE unit of the product: without this SAP prices the manual condition per
        // the pricing unit of the automatic record (e.g. 1000 KG).
        ...(unit && unitOptions?.priceUnit === true
          ? { ConditionQuantity: '1', ConditionQuantityUnit: unit }
          : {}),
      }];
    }
  }

  return item;
}

// Opt-in (s4SalesDocument.headerDates): header dates SAP needs to price a quotation, sent with the
// calendar day of the customer's time zone (never UTC, which is already tomorrow in the evening).
// A value the deal mapping already brings is kept. Delivery and validity end are not touched here:
// they keep coming from the deal close date through the mapping.
export const S4_HEADER_DATE_FIELDS = Object.freeze([
  'SalesQuotationDate',
  'PricingDate',
  'BindingPeriodValidityStartDate',
  'CustomerPurchaseOrderDate',
]);

function resolveS4HeaderDates({ payload, headerDates, now }) {
  if (headerDates?.enabled !== true) {
    return {};
  }

  const day = localDayIn(headerDates.timeZone, now, 'de la configuración de fechas de la cotización');
  const dates = {};

  for (const field of S4_HEADER_DATE_FIELDS) {
    if (!toNonEmptyString(payload[field])) {
      dates[field] = `${day}T00:00:00`;
    }
  }

  return dates;
}

function buildItems({ lineItems, ...itemContext }) {
  const items = (Array.isArray(lineItems) ? lineItems : []).map((lineItem, index) => (
    buildS4QuotationItem({ lineItem, lineNum: (index + 1) * 10, ...itemContext })
  ));

  if (!items.length) {
    throw new PermanentWebhookError('Se requiere al menos un line_item para crear la oferta en S/4');
  }

  return items;
}

// Header-level pricing condition fed from a RAW deal property (mapped fields are keyed by SAP
// name, so the configured HubSpot property name cannot be looked up there). Returns null, never
// throws, when the block is not configured or the amount/currency cannot be resolved: a missing
// freight must not block the quotation, and a guessed currency would price it wrongly.
function buildFreightPricingElement({ freightCondition, deal, transactionCurrency }) {
  const conditionType = toNonEmptyString(freightCondition?.conditionType);
  const dealField = toNonEmptyString(freightCondition?.dealField);

  if (!conditionType || !dealField) {
    return null;
  }

  const rawAmount = deal?.[dealField];
  const amount = toNonEmptyString(rawAmount) ? normalizeNumber(rawAmount, null) : null;

  if (!Number.isFinite(amount) || amount <= 0) {
    return null;
  }

  const currencyField = toNonEmptyString(freightCondition?.currencyField);
  const currency = (currencyField && toNonEmptyString(deal?.[currencyField])) || transactionCurrency;

  if (!currency) {
    return null;
  }

  return { ConditionType: conditionType, ConditionRateValue: String(amount), ConditionCurrency: currency };
}

export function buildS4QuotationPayload({
  soldToParty,
  lineItems,
  productMappings,
  lineMappings = [],
  mappedDealFields = {},
  salesDocumentConfig,
  warehouseFields = [],
  salesPersonId = null,
  deal = null,
  unitContext = null,
  logger = null,
  now = new Date(),
}) {
  const resolvedSoldToParty = toNonEmptyString(soldToParty);

  if (!resolvedSoldToParty) {
    throw new PermanentWebhookError('SoldToParty es requerido para crear la oferta en S/4');
  }

  const transactionCurrency = toNonEmptyString(mappedDealFields?.TransactionCurrency);

  const to_Item = buildItems({
    lineItems,
    productMappings,
    lineMappings,
    warehouseFields,
    priceConditionType: salesDocumentConfig?.priceConditionType ?? null,
    transactionCurrency,
    unitOptions: unitContext?.unitOptions ?? null,
    unitsByMaterial: unitContext?.unitsByMaterial ?? null,
    logger,
  });

  // Se resuelve DESPUÉS de to_Item para no cambiar cuál error sale primero cuando el evento
  // tiene además una posición inválida. El orden de las claves del payload tampoco cambia:
  // S4_REQUIRED_HEADER_FIELDS las devuelve en el mismo orden en que se escribían acá.
  const requiredHeaderFields = resolveS4RequiredHeaderFields({
    mappedDealFields,
    salesDocumentConfig,
  });

  const payload = {
    ...expandS4ODataKeys(pickUnreserved(mappedDealFields, S4_RESERVED_HEADER_FIELDS), { logger }),
    ...requiredHeaderFields,
    SoldToParty: resolvedSoldToParty,
    to_Item,
  };

  Object.assign(payload, resolveS4HeaderDates({
    payload,
    headerDates: salesDocumentConfig?.headerDates,
    now,
  }));

  const partnerFunction = toNonEmptyString(salesDocumentConfig?.salesPersonPartnerFunction);
  const personnel = toNonEmptyString(salesPersonId);

  // Mismo criterio que DocumentsOwner en B1: si no se resuelve, la clave no viaja. Mandarla
  // en null deja el documento sin asignar igual, pero además ensucia el payload.
  if (partnerFunction && personnel) {
    payload.to_Partner = [{ PartnerFunction: partnerFunction, Personnel: personnel }];
  }

  const freightElement = buildFreightPricingElement({
    freightCondition: salesDocumentConfig?.freightCondition,
    deal,
    transactionCurrency,
  });

  if (freightElement) {
    payload.to_PricingElement = [freightElement];
  }

  return payload;
}

export default {
  buildS4QuotationPayload,
  buildS4QuotationItem,
  collectS4Materials,
  resolveS4Plant,
  resolveS4HeaderFieldValue,
  resolveS4RequiredHeaderFields,
  S4_REQUIRED_HEADER_FIELDS,
  S4_RESERVED_HEADER_FIELDS,
  S4_RESERVED_LINE_FIELDS,
};
