import { calculateUnitPriceWithMisc } from '#domain/prices/misc-price-calculation.service.js';
import { PermanentWebhookError } from '#shared/errors/index.js';
import { hasByPath, pickByPath } from '#shared/utils/object-path.utils.js';
import { normalizeInteger, normalizeNumber, toNonEmptyString } from '#shared/utils/string.utils.js';

// Un workflow de HubSpot mal configurado serializa una propiedad vacia como el TEXTO 'null' o
// 'undefined' en vez de omitirla. Verificado en produccion: el tenant noelito manda "null" en
// numero_de_contacto_secundario y direccion_de_facturacion, y hoy eso se escribe literal en
// U_ACO_Telefono2 y Address de sus ordenes de SAP.
//
// El descarte NO va en toNonEmptyString a proposito: esa funcion tiene 208 usos en 34 archivos,
// la mayoria identificadores (hs_object_id, portalId, hs_sku, cardCode), asi que cambiarle la
// semantica exige su propia rama para poder atribuir cualquier regresion.
const EMPTY_TEXT_SENTINELS = new Set(['null', 'undefined']);

function isEmptyTextSentinel(value) {
  return typeof value === 'string' && EMPTY_TEXT_SENTINELS.has(value.trim().toLowerCase());
}

// Un valor de puros espacios (o tabs/saltos de linea) es la misma clase de basura que ''
// o los textos "null"/"undefined": la propiedad de HubSpot esta vacia mas alla de como el
// workflow la haya serializado. Se descarta en silencio igual que '', sin warn: no es un
// texto reconocible como error de configuracion, es simplemente vacio.
//
// El valor que SI viaja no se recorta aca: esta funcion solo decide si la clave se agrega,
// nunca transforma el valor guardado. Un 'texto ' con espacio final tiene que llegar a SAP
// tal cual. Solo strings entran a este chequeo; numeros, booleanos (incluido 0 y false) y
// arrays no son texto y siguen viajando sin tocar.
function isBlankString(value) {
  return typeof value === 'string' && value.trim() === '';
}

// `clearEmptyValues` cambia lo que significa un valor vacio: con la bandera apagada (default, y
// el comportamiento historico de los cuatro flujos) la clave se omite, asi que SAP conserva lo que
// tenga. Con la bandera prendida, una propiedad que llega PRESENTE y vacia viaja como '' para
// borrar el campo en SAP.
//
// La distincion es entre "la clave no vino" y "la clave vino vacia", y necesita hasByPath: el
// return de pickByPath normaliza undefined a null, asi que colapsa los dos casos. Sin eso, la
// bandera borraria tambien los campos que el workflow simplemente no maneja.
//
// Solo la usa el PATCH de lineas de buildQuotationLineUpdates. La cabecera queda afuera a
// proposito: ahi la omision es lo que protege los campos que alguien corrige a mano en SAP.
export function mapHubspotToSapFields(source, mappings, { logger = null, clearEmptyValues = false } = {}) {
  const mapped = {};

  for (const mapping of Array.isArray(mappings) ? mappings : []) {
    if (mapping?.isActive === false) {
      continue;
    }

    const sourceField = String(mapping?.sourceField || '').trim();
    const targetField = String(mapping?.targetField || '').trim();
    if (!sourceField || !targetField) {
      continue;
    }

    const value = pickByPath(source, targetField);

    // Se avisa en vez de descartar en silencio: el valor sucio viene de un workflow mal
    // configurado, y este warn es lo que hace que alguien lo corrija en HubSpot, que es donde
    // corresponde. Un null real no pasa por aca, asi que el log no se llena de ruido.
    if (isEmptyTextSentinel(value)) {
      logger?.warn?.({
        msg: 'Propiedad de HubSpot descartada por llegar como el texto "null"/"undefined"',
        sapField: sourceField,
        hubspotProperty: targetField,
        value,
      });
    }

    const isEmpty = value === null
      || typeof value === 'undefined'
      || isBlankString(value)
      || isEmptyTextSentinel(value);

    if (!isEmpty) {
      mapped[sourceField] = value;
      continue;
    }

    if (clearEmptyValues && hasByPath(source, targetField)) {
      mapped[sourceField] = '';
    }
  }

  return mapped;
}

// Header fields owned by the builders (or with dedicated coercion, like PaymentGroupCode)
// are excluded from the generic deal-mapping spread so mapped raw values cannot clobber them.
//
// DocumentsOwner entra aca por el mismo motivo, y ademas arregla un bug latente: su mapeo
// `DocumentsOwner -> <propiedad>` existe para decir DE DONDE sale el digitador, no para
// copiar el valor. Sin reservarlo, el spread escribia el hubspot_owner_id crudo
// ('82929068') en un campo donde SAP espera un EmployeeID entero, sin pasar por la
// traduccion de OwnerMappings. Quien lo resuelve es resolveDocumentsOwnerCode.
const RESERVED_HEADER_FIELDS = new Set([
  'CardCode',
  'DocDueDate',
  'DocumentLines',
  'PaymentGroupCode',
  'DocumentsOwner',
]);

// BoDocSpecialLineType member for a free-text special line (the alternative is dslt_Subtotal).
const SPECIAL_LINE_TYPE_TEXT = 'dslt_Text';

// SAP expects DocumentSpecialLines as a collection of line objects, but a FieldMapping can only
// copy a scalar HubSpot property: `texto_gobierno` arrives as plain text. Service Layer does not
// reject a malformed entry — it drops the whole collection and stores [], so the text is lost
// with no error anywhere. The string is reshaped here into the collection SAP actually expects.
//
// Both LineType and AfterLineNumber are required: a special line is positioned relative to the
// document lines, so without an anchor SAP has nowhere to put it and discards it in silence.
// This was verified against the DocumentSpecialLine ComplexType in the Service Layer $metadata
// after a first attempt sending only LineNum + LineText came back as [] on a GET by key.
//
// The whole text becomes a single line on purpose. Its newlines mix soft wraps ("Capacidad de \n
// hojas en bandeja") with real separators ("O.C: 111931\nCódigo Artículo: 36351"), so splitting
// on them would cut sentences in half.
export function normalizeDocumentSpecialLines(value, { afterLineNumber = 0 } = {}) {
  if (Array.isArray(value)) {
    return value.length ? value : null;
  }

  const lineText = toNonEmptyString(value);

  if (!lineText) {
    return null;
  }

  return [
    {
      LineType: SPECIAL_LINE_TYPE_TEXT,
      AfterLineNumber: afterLineNumber,
      LineText: lineText,
    },
  ];
}

// Exportada porque el PATCH de ProcessHubspotUpdateQuotation la necesita: sin ella, un mapeo
// podria pisar CardCode o DocumentLines en la actualizacion de una oferta, y DocumentSpecialLines
// llegaria como texto plano en vez de como la coleccion que SAP espera.
export function pickMappedHeaderFields(mappedDealFields, { documentLineCount = 0 } = {}) {
  const fields = {};

  for (const [field, value] of Object.entries(mappedDealFields || {})) {
    if (RESERVED_HEADER_FIELDS.has(field)) {
      continue;
    }

    if (field === 'DocumentSpecialLines') {
      // Anchor the text after the last document line: SAP numbers lines from 0.
      const specialLines = normalizeDocumentSpecialLines(value, {
        afterLineNumber: Math.max(documentLineCount - 1, 0),
      });
      if (specialLines) {
        fields[field] = specialLines;
      }
      continue;
    }

    fields[field] = value;
  }

  return fields;
}

// This is a DIFFERENT criterion from RESERVED_HEADER_FIELDS above, hence its own Set: that one
// is "the builder already owns this field" (CardCode, DocDueDate, DocumentLines, PaymentGroupCode
// are computed elsewhere when a document is CREATED), while this one is "SAP will not let you
// change this on a document that already exists". Series/DocNum/DocType/DocEntry identify the
// document itself, and DocDate/TaxDate are posting dates fixed at creation. None of that applies
// while creating: mixing the two lists would also strip these fields from buildOrderPayload and
// buildQuotationPayload, where they DO need to travel.
//
// Verified against production data: tenant printer has Series, DocumentSpecialLines, TaxDate and
// DocDate mapped in dealOrdersQuotationsMappings (a single list shared by order/quotation
// creation, conversion, AND the quotation PATCH). It does not use updateQuotation today, but any
// tenant that maps one of these and later edits quotation lines would send it in a PATCH; Service
// Layer rejects the whole PATCH rather than the offending field, so line sync would silently stop
// landing with a symptom that does not point back to the mapping.
//
// THIS LIST IS PARTIAL. The six names above are only the ones observed in printer's mappings;
// they are not the full set of fields SAP refuses to change on an existing document. printer
// alone has 81 rows in that context, and its payload also carries DocCurrency and DocRate
// (currency / exchange rate), which SAP equally rejects on a PATCH and which are NOT covered
// here. Before enabling updateQuotation for a tenant that does not use it today, audit that
// tenant's deal/orders-quotations mappings against the fields Service Layer disallows on PATCH:
// an uncovered field makes the WHOLE PATCH fail, and the symptom looks like broken line sync,
// not a header mapping problem.
export const IMMUTABLE_ON_PATCH_FIELDS = new Set(['Series', 'DocNum', 'DocDate', 'TaxDate', 'DocType', 'DocEntry']);

// Line fields owned by mapDocumentLines (or resolved through dedicated coercion, like TaxCode
// by rate or UnitPrice by misc calculation) are excluded from the generic line-mapping spread
// so mapped raw values cannot clobber them.
const RESERVED_LINE_FIELDS = new Set([
  'ItemCode',
  'Quantity',
  'UnitPrice',
  'WarehouseCode',
  'DiscountPercent',
  'TaxCode',
  'LineNum',
  'BaseType',
  'BaseEntry',
  'BaseLine',
]);

// Exportada porque el PATCH de buildQuotationLineUpdates la necesita: sin ella, un mapeo de
// linea podria pisar el LineNum que identifica la linea a actualizar, o el ItemCode/Quantity/
// UnitPrice que este builder resuelve con su propia coercion.
export function pickMappedLineFields(mappedLineFields) {
  const fields = {};

  for (const [field, value] of Object.entries(mappedLineFields || {})) {
    if (!RESERVED_LINE_FIELDS.has(field)) {
      fields[field] = value;
    }
  }

  return fields;
}

// SAP wants a plain YYYY-MM-DD. HubSpot date properties reach us either already formatted
// (optionally with a time component) or as epoch millis, depending on how the workflow
// serializes them, so both shapes are normalized here. Anything else yields null.
function normalizeSapDate(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }

  const raw = toNonEmptyString(value);
  if (!raw) {
    return null;
  }

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]|$)/.exec(raw);
  if (isoMatch) {
    const [, year, month, day] = isoMatch.map(Number);
    // Rejects things like 2026-13-45 that match the shape but are not real dates.
    const parsed = new Date(Date.UTC(year, month - 1, day));
    const isRealDate = parsed.getUTCFullYear() === year
      && parsed.getUTCMonth() === month - 1
      && parsed.getUTCDate() === day;

    return isRealDate ? parsed.toISOString().slice(0, 10) : null;
  }

  // Epoch millis (HubSpot stores date properties as midnight UTC). Seconds-precision
  // values are not accepted: they would silently resolve to 1970.
  if (/^\d{12,}$/.test(raw)) {
    const parsed = new Date(Number(raw));
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
  }

  return null;
}

// Precedence: mapped HubSpot value (FieldMapping DocDueDate -> docduedate) → today.
// DocDueDate is mandatory in SAP, so an absent or unusable value degrades to today
// rather than failing the document.
export function resolveDocDueDate({ mappedDeal = null, now = new Date() } = {}) {
  return normalizeSapDate(mappedDeal?.DocDueDate) ?? now.toISOString().slice(0, 10);
}

// Precedence: mapped HubSpot value → tenant config default (groupCodeDefauls) → null (omit).
export function resolvePaymentGroupCode({ mappedDeal, groupCodeDefaults }) {
  const mappedValue = normalizeInteger(mappedDeal?.PaymentGroupCode);
  if (mappedValue !== null) {
    return mappedValue;
  }

  return normalizeInteger(groupCodeDefaults?.PaymentGroupCode);
}

export function resolveHubspotPropertyNameBySapField(mappings, sapField, fallback = null) {
  const match = (Array.isArray(mappings) ? mappings : []).find(
    (mapping) => String(mapping?.sourceField || '').trim() === sapField
      && String(mapping?.targetField || '').trim()
  );

  return match ? String(match.targetField).trim() : fallback;
}

export function resolveContactDisplayName(contact) {
  const fullName = [
    toNonEmptyString(contact?.firstname),
    toNonEmptyString(contact?.lastname),
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  return toNonEmptyString(
    fullName
    || contact?.name
    || contact?.email
    || contact?.hs_object_id
  );
}

export function buildDefaultBusinessPartnerCardCode({ company, contact, companyExists }) {
  const sourceObjectId = toNonEmptyString(
    companyExists ? company?.hs_object_id : contact?.hs_object_id
  );
  const normalizedSource = String(sourceObjectId || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

  const dynamicPart = (normalizedSource
    ? normalizedSource.slice(-12)
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(-12);

  return `CL${dynamicPart}`.slice(0, 15);
}

const DEFAULT_DISCOUNT_FIELD = 'hs_discount_percentage';

// Resolves the line discount from the configured HubSpot field. Discounts are gated on
// `requireDiscounts.isRequired`: when false (or unset) the discount is not applied and the
// caller's fallback is returned. The field to read comes from `fieldMappings.Discount`
// (default `hs_discount_percentage`).
function resolveLineDiscount(lineItem, discountConfig, fallback) {
  if (!discountConfig?.isRequired) {
    return fallback;
  }

  const field = toNonEmptyString(discountConfig?.fieldMappings?.Discount)
    || DEFAULT_DISCOUNT_FIELD;

  return normalizeNumber(lineItem?.[field], fallback);
}

function resolveTaxCodeByRate(taxCodes, taxRate) {
  const rawRate = toNonEmptyString(taxRate);
  if (!rawRate) {
    return null;
  }

  const normalizedRate = normalizeNumber(rawRate, null);
  if (!Number.isFinite(normalizedRate)) {
    throw new PermanentWebhookError(`Invalid hs_tax_rate ${rawRate}`);
  }

  const match = (Array.isArray(taxCodes) ? taxCodes : []).find((taxCode) => {
    const configuredRate = normalizeNumber(taxCode?.Rate, null);
    return Number.isFinite(configuredRate) && configuredRate === normalizedRate;
  });
  const taxCode = toNonEmptyString(match?.Code);

  if (!taxCode) {
    throw new PermanentWebhookError(`TaxCode is not configured for hs_tax_rate ${rawRate}`);
  }

  return taxCode;
}

function resolveUnitPrice({ mapped, lineItem, miscPriceCalculationConfig }) {
  const originalPriceTargetProperty = toNonEmptyString(
    miscPriceCalculationConfig?.originalPriceTargetProperty
  );
  const configuredOriginalPrice = originalPriceTargetProperty
    ? normalizeNumber(pickByPath(lineItem, originalPriceTargetProperty), null)
    : null;

  if (miscPriceCalculationConfig?.enableMiscPriceCalculation) {
    const priceCalculation = calculateUnitPriceWithMisc({
      sapPrice: configuredOriginalPrice,
      lineItem,
      config: miscPriceCalculationConfig,
    });

    return {
      unitPrice: priceCalculation.price,
      warning: priceCalculation.warning,
    };
  }

  return {
    unitPrice: normalizeNumber(
      mapped?.UnitPrice ?? lineItem?.hs_effective_unit_price ?? lineItem?.price,
      0
    ),
    warning: null,
  };
}

// `productMappings` (product/product) drive the SAP -> HubSpot product sync and are only read
// here to resolve ItemCode/Quantity/UnitPrice. `lineMappings` (product/orders-quotations) are
// the HubSpot -> SAP line fields and are the only ones spread into the line, so product sync
// fields like Price or QuantityOnStock can never reach DocumentLines.
export function mapDocumentLines({
  lineItems,
  productMappings,
  lineMappings = [],
  taxCodes = [],
  miscPriceCalculationConfig = null,
  discountConfig = null,
  logger = null,
}) {
  const lines = [];

  for (const lineItem of lineItems) {
    const mapped = mapHubspotToSapFields(lineItem, productMappings, { logger });
    const itemCode = toNonEmptyString(mapped?.ItemCode || lineItem?.hs_sku || lineItem?.itemCode);
    const quantity = normalizeNumber(mapped?.Quantity ?? lineItem?.quantity, 1);
    const discount = resolveLineDiscount(lineItem, discountConfig, 0);
    const { unitPrice, warning } = resolveUnitPrice({ mapped, lineItem, miscPriceCalculationConfig });

    if (!itemCode) {
      throw new PermanentWebhookError('ItemCode/hs_sku is required in line_items mapping');
    }

    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new PermanentWebhookError(`Invalid quantity for item ${itemCode}`);
    }

    if (warning) {
      logger?.warn?.({
        msg: warning,
        itemCode,
      });
    }

    const mappedLine = pickMappedLineFields(mapHubspotToSapFields(lineItem, lineMappings, { logger }));
    const line = {
      ...mappedLine,
      ItemCode: itemCode,
      Quantity: quantity,
      WarehouseCode: lineItem.warehouses,
    };

    // B1 takes either the net price or the VAT-inclusive price, never both.
    if (!Object.prototype.hasOwnProperty.call(mappedLine, 'PriceAfterVAT')) {
      line.UnitPrice = Number.isFinite(unitPrice) ? unitPrice : 0;
    }

    if (discount !== 0) {
      line.DiscountPercent = discount;
    }

    const taxCode = resolveTaxCodeByRate(taxCodes, lineItem?.hs_tax_rate);

    if (taxCode) {
      line.TaxCode = taxCode;
    }

    lines.push(line);
  }

  return lines;
}

export function buildOrderPayload({
  cardCode,
  documentLines,
  slpCode = null,
  documentsOwner = null,
  paymentGroupCode = null,
  mappedDealFields = {},
  addressExtension = null,
}) {
  if (!documentLines.length) {
    throw new PermanentWebhookError('At least one line_item is required to create SAP Order');
  }

  const payload = {
    ...pickMappedHeaderFields(mappedDealFields, { documentLineCount: documentLines.length }),
    CardCode: cardCode,
    DocDueDate: resolveDocDueDate({ mappedDeal: mappedDealFields }),
    DocumentLines: documentLines,
  };

  if (Number.isInteger(slpCode)) {
    payload.SalesPersonCode = slpCode;
  }

  // Omitido cuando no se resuelve, nunca enviado en null: SAP llena DocumentsOwner solo
  // (con el empleado del usuario del Service Layer) y mandar null lo dejaria vacio.
  if (Number.isInteger(documentsOwner)) {
    payload.DocumentsOwner = documentsOwner;
  }

  if (Number.isInteger(paymentGroupCode)) {
    payload.PaymentGroupCode = paymentGroupCode;
  }

  // Omitted when absent or empty, never sent as null: tenants without the address extension
  // mappings keep the exact payload they send today.
  if (addressExtension && Object.keys(addressExtension).length > 0) {
    payload.AddressExtension = addressExtension;
  }

  return payload;
}

// SAP BaseType for Sales Quotation (Oferta de Venta).
export const QUOTATION_BASE_TYPE = 23;

export function buildQuotationPayload({
  cardCode,
  documentLines,
  slpCode = null,
  documentsOwner = null,
  paymentGroupCode = null,
  mappedDealFields = {},
  addressExtension = null,
}) {
  if (!documentLines.length) {
    throw new PermanentWebhookError('At least one line_item is required to create SAP Quotation');
  }

  const payload = {
    ...pickMappedHeaderFields(mappedDealFields, { documentLineCount: documentLines.length }),
    CardCode: cardCode,
    DocDueDate: resolveDocDueDate({ mappedDeal: mappedDealFields }),
    DocumentLines: documentLines,
  };

  if (Number.isInteger(slpCode)) {
    payload.SalesPersonCode = slpCode;
  }

  if (Number.isInteger(documentsOwner)) {
    payload.DocumentsOwner = documentsOwner;
  }

  if (Number.isInteger(paymentGroupCode)) {
    payload.PaymentGroupCode = paymentGroupCode;
  }

  // Omitted when absent or empty, never sent as null: tenants without the address extension
  // mappings keep the exact payload they send today.
  if (addressExtension && Object.keys(addressExtension).length > 0) {
    payload.AddressExtension = addressExtension;
  }

  return payload;
}

// Resuelve, por LineNum de la oferta base, los campos de linea que el asesor cambio en HubSpot
// al convertir (centro de costo, departamento, subdepartamento, ...). Devuelve un Map vacio
// cuando el evento no trae line items, que es el caso de todos los workflows anteriores a esto:
// la conversion sigue funcionando exactamente igual que antes.
//
// El match reusa resolveQuotationLinkLine, la misma funcion que usa el PATCH de la oferta, asi
// que ambos flujos empatan line item de HubSpot con LineNum de SAP con el mismo criterio y las
// mismas prioridades (id de line item -> id de producto -> SKU).
function resolveBaseLineOverrides({ lineItems, lineMappings, baseLines, logger }) {
  const overridesByLineNum = new Map();
  const usedLineNums = new Set();

  for (const lineItem of Array.isArray(lineItems) ? lineItems : []) {
    const matchedLink = resolveQuotationLinkLine(lineItem, baseLines, usedLineNums);

    if (!matchedLink) {
      logger?.warn?.({
        msg: 'Campos de linea ignorados al convertir: no hay LineNum guardado para el line item de HubSpot',
        hubspotLineItemId: toNonEmptyString(lineItem?.hs_object_id || lineItem?.hubspot_id),
        hubspotProductId: toNonEmptyString(lineItem?.hs_product_id),
        sku: toNonEmptyString(lineItem?.hs_sku),
      });
      continue;
    }

    usedLineNums.add(matchedLink.sapLineNum);

    const mappedLine = pickMappedLineFields(
      mapHubspotToSapFields(lineItem, lineMappings, { logger })
    );

    if (Object.keys(mappedLine).length) {
      overridesByLineNum.set(matchedLink.sapLineNum, mappedLine);
    }
  }

  return overridesByLineNum;
}

// La cabecera la copia SAP de la cotización base, así que aquí sólo viajan los campos que el
// tenant mapeó en el contexto deal/orders-quotations. Ese derrame es la ÚNICA fuente de
// NumAtCard, Comments y de cualquier campo extra que el workflow de HubSpot agregue después.
//
// No hay parámetros numAtCard/comments a propósito: un parámetro se aplica DESPUÉS del derrame
// y por lo tanto le gana al mapeo. Eso es exactamente lo que hacía que este builder mandara un
// literal del integrador en Comments y un HS-DEAL-<dealId> fabricado en NumAtCard.
export function buildOrderFromQuotationPayload({
  cardCode,
  baseEntry,
  baseLines,
  slpCode = null,
  documentsOwner = null,
  mappedDealFields = {},
  // Contexto product/orders-quotations, el mismo que derraman mapDocumentLines al crear y
  // buildQuotationLineUpdates al actualizar. Sin esto, un campo que el asesor corrige en los
  // elementos de pedido justo al convertir se quedaba en HubSpot: la cabecera si viajaba (por el
  // derrame de mappedDealFields) pero las lineas se creaban como pura referencia a la oferta.
  lineItems = [],
  lineMappings = [],
  logger = null,
}) {
  const normalizedBaseEntry = baseEntry === null || typeof baseEntry === 'undefined'
    ? null
    : normalizeNumber(baseEntry, null);
  if (!Number.isFinite(normalizedBaseEntry)) {
    throw new PermanentWebhookError('A valid quotation BaseEntry is required to create SAP Order');
  }

  // Los campos van en el MISMO POST que crea la orden, sobre la linea base a la que pertenecen:
  // B1 copia de la oferta todo lo que la linea no traiga explicito, asi que BaseType/BaseEntry/
  // BaseLine mas los campos mapeados actualiza esos campos sin tocar el resto de la linea.
  //
  // No se hace como un PATCH posterior a proposito: la orden ya quedaria creada con los valores
  // viejos y, si el PATCH falla, el flujo es idempotente por dealId (ve la orden y se salta la
  // conversion), asi que el reintento nunca corregiria los campos.
  //
  // MISMA ADVERTENCIA que en buildQuotationLineUpdates: RESERVED_LINE_FIELDS protege lo que este
  // builder posee, pero no es la lista completa de campos que Service Layer rechaza sobre una
  // linea con documento base. Un campo no admitido tumba el POST COMPLETO, no solo esa linea.
  const lineOverrides = resolveBaseLineOverrides({
    lineItems,
    lineMappings,
    baseLines,
    logger,
  });

  const documentLines = (Array.isArray(baseLines) ? baseLines : [])
    .map((line) => normalizeNumber(line?.sapLineNum ?? line, null))
    .filter((baseLine) => Number.isFinite(baseLine))
    .map((baseLine) => ({
      ...(lineOverrides.get(baseLine) || {}),
      BaseType: QUOTATION_BASE_TYPE,
      BaseEntry: normalizedBaseEntry,
      BaseLine: baseLine,
    }));

  if (!documentLines.length) {
    throw new PermanentWebhookError(
      'At least one quotation line (BaseLine) is required to create SAP Order from Quotation'
    );
  }

  const payload = {
    ...pickMappedHeaderFields(mappedDealFields, { documentLineCount: documentLines.length }),
    CardCode: cardCode,
    DocDueDate: resolveDocDueDate({ mappedDeal: mappedDealFields }),
    DocumentLines: documentLines,
  };

  if (Number.isInteger(slpCode)) {
    payload.SalesPersonCode = slpCode;
  }

  // La orden NO hereda el DocumentsOwner de la oferta base: SAP lo vuelve a poner con el
  // usuario del Service Layer al crear el documento nuevo. Por eso se resuelve otra vez aca
  // en vez de confiar en la copia desde la oferta.
  if (Number.isInteger(documentsOwner)) {
    payload.DocumentsOwner = documentsOwner;
  }

  return payload;
}

// Resolves the SAP LineNum for an incoming HubSpot line item against the stored link lines.
// HubSpot workflows are not consistent about which identifier they send (line item id vs
// product id), so we match in priority order: line item id -> product id -> SKU. Already
// matched LineNums are excluded to avoid emitting a duplicate LineNum in the PATCH.
function resolveQuotationLinkLine(lineItem, linkLines, usedLineNums) {
  const candidateIds = [
    toNonEmptyString(lineItem?.hubspot_id),
    toNonEmptyString(lineItem?.hubspotLineItemId),
    // El workflow de conversion a orden manda el id del line item como `hs_object_id` (es el
    // nombre nativo de la propiedad en HubSpot), no como `hubspot_id`. Sin esta entrada ningun
    // line item de ese evento hace match y sus campos se descartan con un warn, no con un error.
    toNonEmptyString(lineItem?.hs_object_id),
    toNonEmptyString(lineItem?.hs_product_id),
    toNonEmptyString(lineItem?.hubspotProductId),
    toNonEmptyString(lineItem?.productId),
  ].filter(Boolean);
  const candidateSkus = [
    toNonEmptyString(lineItem?.hs_sku),
    toNonEmptyString(lineItem?.sku),
    toNonEmptyString(lineItem?.itemCode),
  ].filter(Boolean);

  const lines = (Array.isArray(linkLines) ? linkLines : []).filter((link) => {
    const lineNum = normalizeNumber(link?.sapLineNum, null);
    return Number.isFinite(lineNum) && !usedLineNums.has(lineNum);
  });

  const matchers = [
    (link) => candidateIds.includes(toNonEmptyString(link?.hubspotLineItemId)),
    (link) => candidateIds.includes(toNonEmptyString(link?.hubspotProductId)),
    (link) => candidateSkus.includes(toNonEmptyString(link?.sku)),
  ];

  for (const matcher of matchers) {
    const match = lines.find(matcher);
    if (match) {
      return { sapLineNum: normalizeNumber(match.sapLineNum, null) };
    }
  }

  return null;
}

// Builds the PATCH /Quotations(DocEntry) DocumentLines updating only existing lines
// (price / quantity / discount / mapped line fields) matched by their SAP LineNum.
//
// `lineMappings` es el mismo contexto product/orders-quotations que derrama mapDocumentLines
// en la creacion. Se derrama aca tambien para que un campo de linea editable (ItemDescription,
// U_TEXTO_LIBRE, ...) siga al documento cuando el usuario lo corrige en HubSpot: sin esto el
// campo solo viajaba al crear y la edicion posterior nunca aterrizaba en SAP, sin error.
//
// El derrame respeta la misma semantica de omision que en la creacion: mapHubspotToSapFields no
// produce clave para una propiedad ausente, vacia o con el texto "null"/"undefined", asi que un
// campo que el workflow no manda en ESTE evento no se pisa en SAP.
//
// OJO al habilitar updateQuotation en un tenant nuevo: igual que con IMMUTABLE_ON_PATCH_FIELDS
// en la cabecera, Service Layer rechaza el PATCH COMPLETO si una linea trae un campo que no
// admite cambio en un documento ya creado, y el sintoma se ve como sincronizacion de lineas
// rota, no como problema de mapeo. RESERVED_LINE_FIELDS cubre lo que este builder posee
// (ItemCode, LineNum, BaseType/BaseEntry/BaseLine y los importes), pero NO es la lista completa
// de campos que SAP prohibe cambiar: audita los mapeos product/orders-quotations del tenant
// antes de prender este flujo.
// El proximo LineNum libre es max + 1, NO la cantidad de lineas: borrar una fila del medio deja
// un hueco (verificado contra SAP: conservando 0 y 3, los sobrevivientes siguen siendo 0 y 3), asi
// que `length` colisionaria con una fila viva y la sobreescribiria en silencio.
//
// `documentLineNums` (los LineNum que devolvio el GET a SAP) manda sobre `linkLines`: el link
// puede estar desincronizado justamente por los descuadres que este flujo viene a arreglar.
function resolveNextLineNum({ documentLineNums, linkLines }) {
  const candidates = [
    ...(Array.isArray(documentLineNums) ? documentLineNums : []),
    ...(Array.isArray(linkLines) ? linkLines.map((link) => link?.sapLineNum) : []),
  ]
    // normalizeNumber(null) devuelve 0, no null, asi que un sapLineNum nulo se colaria como 0.
    .filter((value) => value !== null && typeof value !== 'undefined')
    .map((value) => normalizeNumber(value, null))
    .filter((value) => Number.isFinite(value));

  return candidates.length ? Math.max(...candidates) + 1 : 0;
}

export function buildQuotationLineUpdates({ lineItems, productMappings, lineMappings = [], linkLines, documentLineNums = [], taxCodes = [], miscPriceCalculationConfig = null, discountConfig = null, logger = null }) {
  const updates = [];
  const usedLineNums = new Set();
  let nextLineNum = resolveNextLineNum({ documentLineNums, linkLines });

  for (const lineItem of Array.isArray(lineItems) ? lineItems : []) {
    const matchedLink = resolveQuotationLinkLine(lineItem, linkLines, usedLineNums);

    const mapped = mapHubspotToSapFields(lineItem, productMappings, { logger });
    const quantity = normalizeNumber(mapped?.Quantity ?? lineItem?.quantity, null);
    const discount = resolveLineDiscount(lineItem, discountConfig, null);
    const { unitPrice, warning } = resolveUnitPrice({ mapped, lineItem, miscPriceCalculationConfig });
    // Allow changing the warehouse on update (accepts both `warehouseCode` and `warehouses`).
    const warehouseCode = toNonEmptyString(lineItem?.warehouseCode || lineItem?.warehouses);
    const taxCode = resolveTaxCodeByRate(taxCodes, lineItem?.hs_tax_rate);

    if (warning) {
      logger?.warn?.({ msg: warning, sapLineNum: matchedLink?.sapLineNum ?? nextLineNum });
    }

    if (matchedLink) {
      usedLineNums.add(matchedLink.sapLineNum);

      // clearEmptyValues: en una linea que YA existe, una propiedad de HubSpot que llega presente
      // y vacia significa "borra este campo en SAP", no "no lo toques". Sin esto el PATCH omite la
      // clave, SAP conserva el valor anterior (el merge es por LineNum) y un campo que el asesor
      // vacio en HubSpot se queda con el texto viejo para siempre, sin error en ningun lado.
      // La clave AUSENTE del payload se sigue omitiendo: eso es lo que protege un campo que este
      // workflow no maneja.
      const mappedLine = pickMappedLineFields(
        mapHubspotToSapFields(lineItem, lineMappings, { logger, clearEmptyValues: true })
      );

      // ItemDescription es la EXCEPCION al "vacio = borrar" de arriba: en SAP no es un campo libre
      // como U_TEXTO_LIBRE, es la descripcion de la linea. Mandarla como '' la deja literalmente en
      // blanco en la oferta -- verificado en produccion: seis lineas de la 51802 quedaron sin
      // descripcion, SAP NO cae al articulo del maestro por su cuenta.
      //
      // El valor por defecto lo resuelve el workflow de HubSpot, que manda el nombre del producto
      // cuando el asesor no escribio nada (`item_description || name`). Esta guarda es para el dia
      // que eso falte -- un tenant nuevo, alguien que edita el workflow, la propiedad renombrada:
      // omitiendo la clave SAP conserva la descripcion que ya tiene, asi que el peor caso pasa a
      // ser "no se actualizo" en vez de "se borro", que es un error mucho mas barato.
      if (mappedLine.ItemDescription === '') {
        delete mappedLine.ItemDescription;
        logger?.warn?.({
          msg: 'ItemDescription llego vacia: se conserva la que ya tiene SAP. El workflow deberia mandar el nombre del producto como default.',
          sapLineNum: matchedLink.sapLineNum,
          sku: toNonEmptyString(lineItem?.hs_sku),
        });
      }

      const line = { ...mappedLine, LineNum: matchedLink.sapLineNum };

      // B1 takes either the net price or the VAT-inclusive price, never both. Same rule as the
      // create path: when the tenant maps PriceAfterVAT, UnitPrice is omitted so SAP derives it.
      if (
        !Object.prototype.hasOwnProperty.call(mappedLine, 'PriceAfterVAT')
        && Number.isFinite(unitPrice)
      ) {
        line.UnitPrice = unitPrice;
      }

      if (Number.isFinite(quantity) && quantity > 0) {
        line.Quantity = quantity;
      }

      if (Number.isFinite(discount)) {
        line.DiscountPercent = discount;
      }

      if (warehouseCode) {
        line.WarehouseCode = warehouseCode;
      }

      if (taxCode) {
        line.TaxCode = taxCode;
      }

      updates.push(line);
      continue;
    }

    // Line item que no existe en SAP: se da de alta. Antes se descartaba con un warn y el evento
    // terminaba en `completed`, asi que agregar un articulo en HubSpot no llegaba nunca a la
    // oferta y nadie se enteraba.
    //
    // El alta se construye completa, como en mapDocumentLines: SAP no tiene de donde sacar los
    // datos de una fila que esta creando. Aca NO se usa clearEmptyValues -- no hay valor previo
    // que borrar, y mandar '' obligaria a SAP a resolver sus defaults sobre un campo en blanco.
    const itemCode = toNonEmptyString(mapped?.ItemCode || lineItem?.hs_sku || lineItem?.itemCode);
    if (!itemCode) {
      throw new PermanentWebhookError(
        'ItemCode/hs_sku is required to add a new quotation line'
      );
    }

    const newQuantity = normalizeNumber(mapped?.Quantity ?? lineItem?.quantity, 1);
    if (!Number.isFinite(newQuantity) || newQuantity <= 0) {
      throw new PermanentWebhookError(`Invalid quantity for item ${itemCode}`);
    }

    const mappedNewLine = pickMappedLineFields(
      mapHubspotToSapFields(lineItem, lineMappings, { logger })
    );
    const newLine = {
      ...mappedNewLine,
      // Obligatorio en TODA entrada: una linea sin LineNum hace que SAP haga merge POSICIONAL y
      // sobreescriba la fila de ese indice (verificado: una entrada sin LineNum le cambio el
      // ItemCode a la linea 0). SAP responde 204, sin error.
      LineNum: nextLineNum,
      ItemCode: itemCode,
      Quantity: newQuantity,
    };
    nextLineNum += 1;

    // B1 takes either the net price or the VAT-inclusive price, never both.
    if (!Object.prototype.hasOwnProperty.call(mappedNewLine, 'PriceAfterVAT')) {
      newLine.UnitPrice = Number.isFinite(unitPrice) ? unitPrice : 0;
    }

    if (Number.isFinite(discount) && discount !== 0) {
      newLine.DiscountPercent = discount;
    }

    // Se omite cuando viene vacio en vez de mandar null: SAP resuelve el almacen por defecto
    // (verificado, puso '01'), y un null explicito en un PATCH no tiene el mismo trato que en el
    // POST de creacion.
    if (warehouseCode) {
      newLine.WarehouseCode = warehouseCode;
    }

    if (taxCode) {
      newLine.TaxCode = taxCode;
    }

    updates.push(newLine);
  }

  // Ya no es alcanzable por falta de match (esas lineas ahora se dan de alta): solo salta si el
  // evento llego sin ninguna linea, que es un payload roto y no debe vaciar la oferta entera.
  if (!updates.length) {
    throw new PermanentWebhookError('No matching quotation lines found to update');
  }

  return updates;
}
