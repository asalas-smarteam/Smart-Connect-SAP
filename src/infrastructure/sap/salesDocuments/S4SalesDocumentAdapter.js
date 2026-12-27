import { normalizeNumber, toNonEmptyString } from '#shared/utils/string.utils.js';

const SALES_QUOTATION_SERVICE_PATH = '/API_SALES_QUOTATION_SRV';
const SALES_QUOTATION_PATH = `${SALES_QUOTATION_SERVICE_PATH}/A_SalesQuotation`;
const GET_QUOTATION_EXPAND = 'to_Item,to_Item/to_PricingElement';
// Creation payloads number the items '000010', '000020', ...; reads return '10', '20'. Keys sent to
// SAP always use the padded form (one helper below), comparisons use the numeric form.
const ITEM_KEY_LENGTH = 6;

// OData v2 devuelve las colecciones como `{ results: [...] }`. S4GatewayTransport ya
// desenvuelve lo que puede (odataV2Normalizer), pero una navegación anidada en la respuesta
// de un POST puede llegar cruda, así que se contemplan las dos formas.
function readCollection(value) {
  if (Array.isArray(value)) {
    return value;
  }
  return Array.isArray(value?.results) ? value.results : [];
}

// OJO con normalizeNumber a secas: `Number('')` y `Number(null)` valen 0, que ES finito. La
// guardia de descartar el vacío con toNonEmptyString ANTES de parsear aplica tanto al número
// de documento como al de posición: para el documento, un 0 falso guardaría un DocEntry que
// apunta a un documento inexistente; para la posición el daño es peor, porque 0 SÍ es un
// LineNum legítimo en el modelo de Business One, así que una posición corrupta (una línea
// borrada, un payload malformado del gateway) se confundiría en silencio con la primera línea
// real del documento en vez de quedar señalizada como inválida. Se extrae a una función con
// nombre para que el patrón viva en un solo sitio y no se repita el olvido.
function parseFiniteNumberOrNull(value) {
  const rawValue = toNonEmptyString(value);
  const parsed = rawValue === null ? null : normalizeNumber(rawValue, null);
  return Number.isFinite(parsed) ? parsed : null;
}

// S/4 tiene UN solo número de documento, así que DocEntry y DocNum son el mismo valor. Las
// posiciones son '000010', '000020': se guardan como 10, 20, que es lo que el modelo de
// SapDocumentLink acepta en sapLineNum (Number).
export function normalizeS4QuotationResponse(raw) {
  const documentNumber = parseFiniteNumberOrNull(raw?.SalesQuotation);
  // S/4 number ranges can carry a prefix (e.g. "AB10007275"), so the number is not always
  // numeric. DocEntry/DocNum stay numeric-or-null because SapDocumentLink stores them as
  // Number; the raw text travels separately for consumers that can hold a string.
  const rawNumber = raw?.SalesQuotation;
  const documentNumberText = rawNumber === undefined || rawNumber === null
    ? null
    : String(rawNumber).trim() || null;

  // La entidad de SAP se queda en el nivel superior (como la de B1 en sapAudit.responseSap);
  // los campos normalizados van después para que ganen sobre cualquier campo homónimo.
  return {
    ...raw,
    DocEntry: documentNumber,
    DocNum: documentNumber,
    DocumentNumber: documentNumberText,
    DocumentLines: readCollection(raw?.to_Item).map((item) => ({
      LineNum: parseFiniteNumberOrNull(item?.SalesQuotationItem),
    })),
  };
}

// OData v2 string literal: single quotes doubled, the rest percent-encoded for the URL path.
export function quoteODataString(value) {
  return `'${encodeURIComponent(String(value).replace(/'/g, "''"))}'`;
}

function assertQuotationId(quotationId) {
  const id = toNonEmptyString(quotationId);
  if (!id) {
    throw new Error('quotation id is required');
  }
  return id;
}

// "The quotation no longer exists" is decided narrowly: HTTP 404 AND an OData error body (a JSON
// `error.code`) on a call this adapter made against the quotation entity itself. A 404 without that
// body (a wrong service path is answered by the ICF layer as plain HTML or XML) is NOT "gone": it is
// a configuration failure and must not free the link of a quotation that may still exist.
// The exact OData error code SAP uses for a missing quotation is not verified, so it is not matched.
export function isQuotationEntityNotFound(error) {
  if (Number(error?.response?.status) !== 404) {
    return false;
  }

  const code = error?.response?.data?.error?.code;

  return typeof code === 'string' && code.trim() !== '';
}

function padItemNumber(lineNum) {
  const numeric = parseFiniteNumberOrNull(lineNum);
  if (numeric === null) {
    throw new Error(`invalid quotation item number: ${lineNum}`);
  }
  return String(numeric).padStart(ITEM_KEY_LENGTH, '0');
}

function buildItemKeyFields(quotationId, lineNum) {
  return `SalesQuotation=${quoteODataString(assertQuotationId(quotationId))},SalesQuotationItem=${quoteODataString(padItemNumber(lineNum))}`;
}

export function buildQuotationItemKey(quotationId, lineNum) {
  return `A_SalesQuotationItem(${buildItemKeyFields(quotationId, lineNum)})`;
}

// Step and counter are echoed exactly as the GET returned them: they come from SAP, so guessing a
// padding here could only make a valid key invalid.
export function buildQuotationItemPricingKey(quotationId, lineNum, { step, counter }) {
  return `A_SalesQuotationItemPrcgElmnt(${buildItemKeyFields(quotationId, lineNum)},PricingProcedureStep=${quoteODataString(step)},PricingProcedureCounter=${quoteODataString(counter)})`;
}

function normalizePricingElement(element) {
  return {
    conditionType: toNonEmptyString(element?.ConditionType),
    rate: parseFiniteNumberOrNull(element?.ConditionRateValue),
    currency: toNonEmptyString(element?.ConditionCurrency),
    step: toNonEmptyString(element?.PricingProcedureStep),
    counter: toNonEmptyString(element?.PricingProcedureCounter),
    // The pricing unit the rate is per (1.02 per 1000 KG is not 1.02 per 1 KG) and whether this is
    // the element a seller set by hand: a quotation holds an automatic and a manual one of the same
    // condition type.
    quantity: parseFiniteNumberOrNull(element?.ConditionQuantity),
    quantityUnit: toNonEmptyString(element?.ConditionQuantityUnit),
    isManual: element?.ConditionIsManuallyChanged === true || element?.ConditionIsManuallyChanged === 'true',
  };
}

function normalizeItem(item) {
  return {
    lineNum: parseFiniteNumberOrNull(item?.SalesQuotationItem),
    material: toNonEmptyString(item?.Material),
    plant: toNonEmptyString(item?.Plant),
    quantity: parseFiniteNumberOrNull(item?.RequestedQuantity),
    quantityUnit: toNonEmptyString(item?.RequestedQuantityUnit),
    status: toNonEmptyString(item?.SDProcessStatus),
    rejectionReason: toNonEmptyString(item?.SalesDocumentRjcnReason),
    pricing: readCollection(item?.to_PricingElement).map(normalizePricingElement),
  };
}

// The transport strips OData __metadata, so the weak ETag (derived from the header
// LastChangeDateTime, the only concurrency-controlled property of the service) is not available
// here; `lastChangeDateTime` is returned instead. Phase 1 only touches items, which declare no
// concurrency property. A header edit must extend the transport to surface the ETag response header.
export function normalizeS4QuotationDetails(raw) {
  return {
    header: {
      id: toNonEmptyString(raw?.SalesQuotation),
      overallStatus: toNonEmptyString(raw?.OverallSDProcessStatus),
      currency: toNonEmptyString(raw?.TransactionCurrency),
      lastChangeDateTime: toNonEmptyString(raw?.LastChangeDateTime),
      soldToParty: toNonEmptyString(raw?.SoldToParty),
      salesOrganization: toNonEmptyString(raw?.SalesOrganization),
      distributionChannel: toNonEmptyString(raw?.DistributionChannel),
    },
    items: readCollection(raw?.to_Item).map(normalizeItem),
  };
}

export class S4SalesDocumentAdapter {
  constructor({ transport }) {
    if (!transport) {
      throw new Error('transport is required for S4SalesDocumentAdapter');
    }
    this.transport = transport;
  }

  // `sapConfig` se acepta y se ignora: el transporte ya se construyó con él en la factory.
  // Está en la firma porque el puerto es uno solo para los dos flavors.
  async createQuotation({ quotationPayload }) {
    const created = await this.transport.request({
      method: 'post',
      path: SALES_QUOTATION_PATH,
      body: quotationPayload,
    });

    return normalizeS4QuotationResponse(created);
  }

  async getQuotation({ quotationId }) {
    const raw = await this.transport.request({
      method: 'get',
      path: `${SALES_QUOTATION_PATH}(${quoteODataString(assertQuotationId(quotationId))})`,
      query: { $expand: GET_QUOTATION_EXPAND },
    });

    return normalizeS4QuotationDetails(raw);
  }

  // `quantityUnit` is only sent when the tenant turned on the unit option. Whether SAP accepts a
  // unit change on an existing item is not verified: a rejection surfaces as the transport error.
  async patchQuotationItem({ quotationId, lineNum, quantity, quantityUnit }) {
    return this.transport.request({
      method: 'patch',
      path: `${SALES_QUOTATION_SERVICE_PATH}/${buildQuotationItemKey(quotationId, lineNum)}`,
      body: {
        RequestedQuantity: String(quantity),
        ...(toNonEmptyString(quantityUnit) ? { RequestedQuantityUnit: quantityUnit } : {}),
      },
    });
  }

  // A_SalesQuotationItemPrcgElmnt is not creatable: a price change always patches the element the
  // item already has (identified by the step/counter the GET returned).
  // `conditionQuantityUnit` (with `conditionQuantity`) is only sent when the tenant turned on the
  // price unit option; SAP may refuse to change it on an existing item, and that error surfaces as is.
  async patchQuotationItemPricing({
    quotationId, lineNum, step, counter, rate, conditionQuantity, conditionQuantityUnit,
  }) {
    return this.transport.request({
      method: 'patch',
      path: `${SALES_QUOTATION_SERVICE_PATH}/${buildQuotationItemPricingKey(quotationId, lineNum, { step, counter })}`,
      body: {
        ConditionRateValue: String(rate),
        ...(toNonEmptyString(conditionQuantityUnit)
          ? { ConditionQuantity: String(conditionQuantity ?? 1), ConditionQuantityUnit: conditionQuantityUnit }
          : {}),
      },
    });
  }

  // The item body must carry the document key: the service answers 400 "Falta ID de documento de
  // ventas" when only the navigation URL names the quotation (verified against a non-production
  // system).
  async createQuotationItem({ quotationId, item }) {
    const id = assertQuotationId(quotationId);

    return this.transport.request({
      method: 'post',
      path: `${SALES_QUOTATION_PATH}(${quoteODataString(id)})/to_Item`,
      body: { SalesQuotation: id, ...item },
    });
  }

  // Deletes the whole quotation. A_SalesQuotation is deletable per $metadata, but the header has a
  // concurrency-controlled property (LastChangeDateTime), so the DELETE needs `If-Match` with the
  // entity's current weak ETag: it is read first and sent back as is, never replaced by `*` (a
  // 412 means someone changed the quotation in between and surfaces as the transport error).
  //
  // Resolves `{ deleted: true }` when SAP deleted it and `{ deleted: false, alreadyGone: true }`
  // when the quotation entity does not exist (see isQuotationEntityNotFound). Any other failure
  // rejects with the transport error untouched. NOT verified against SAP: no real DELETE was run.
  async deleteQuotation({ quotationId }) {
    const id = assertQuotationId(quotationId);
    const entityPath = `${SALES_QUOTATION_PATH}(${quoteODataString(id)})`;

    let etag;
    try {
      ({ etag } = await this.transport.request({
        method: 'get',
        path: entityPath,
        returnEtag: true,
      }));
    } catch (error) {
      if (isQuotationEntityNotFound(error)) {
        return { deleted: false, alreadyGone: true };
      }
      throw error;
    }

    if (!etag) {
      // Without the ETag SAP would answer 428/412 anyway; failing here keeps the message ours.
      throw new Error(`SAP returned no ETag for quotation ${id}; it cannot be deleted safely`);
    }

    try {
      await this.transport.request({
        method: 'delete',
        path: entityPath,
        headers: { 'If-Match': etag },
      });
    } catch (error) {
      if (isQuotationEntityNotFound(error)) {
        return { deleted: false, alreadyGone: true };
      }
      throw error;
    }

    return { deleted: true, alreadyGone: false };
  }

  async deleteQuotationItem({ quotationId, lineNum }) {
    return this.transport.request({
      method: 'delete',
      path: `${SALES_QUOTATION_SERVICE_PATH}/${buildQuotationItemKey(quotationId, lineNum)}`,
    });
  }
}

export default S4SalesDocumentAdapter;
