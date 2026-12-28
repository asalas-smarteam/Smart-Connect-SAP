import {
  buildQuotationPayload,
  mapDocumentLines,
  mapHubspotToSapFields,
  resolvePaymentGroupCode,
} from '#domain/orders/order-builder.service.js';
import { buildAddressExtension } from '#domain/orders/address-extension.service.js';
import {
  resolveDealContactEmployeeCode,
  resolveEventPayload,
} from '../services/webhook-payload.service.js';
import {
  buildSapDocumentLinkLines,
  createDocumentAuditTrail,
  mergeHubspotResponses,
  resolveDocumentSalesPerson,
  resolveDocumentSalesPersonId,
  resolveDocumentSlpCode,
  resolveDocumentsOwnerCode,
} from './webhookQuotationSupport.js';
import { createNoopSapCallRecorder } from '../services/sap-call-audit.service.js';
import { BusinessPartnerPayloadStrategyFactory } from '#domain/business-partners/business-partner-payload.factory.js';
import LegacyWhitelistBusinessPartnerPayloadStrategy from '#domain/business-partners/strategies/legacy-whitelist-bp-payload.strategy.js';
import FullMappedBusinessPartnerPayloadStrategy from '#domain/business-partners/strategies/full-mapped-bp-payload.strategy.js';
import { B1DocumentBusinessPartnerResolver } from './businessPartner/B1DocumentBusinessPartnerResolver.js';
import {
  resolveS4HeaderFieldValue,
  resolveS4RequiredHeaderFields,
} from '#domain/orders/s4-sales-document-builder.service.js';
import { assertS4QuotationValidity } from '#domain/orders/s4-quotation-validity.service.js';
import { assertS4ExportIncoterm } from '#domain/orders/s4-export-incoterm.service.js';
import { assertS4SalesPerson } from '#domain/orders/s4-salesperson.service.js';
import { SAP_FLAVORS, normalizeSapFlavor } from '#domain/sap/sap-flavor.constants.js';
import { normalizeNumber, toNonEmptyString } from '#shared/utils/string.utils.js';
import { resolveS4QuotationUnitContext } from './s4QuotationUnits.js';
import {
  buildCreditLimitNoticeBody,
  centsToDecimalString,
  evaluateCreditLimit,
  parseExchangeRate,
  readCreditExposureFigures,
  toCents,
} from '#domain/business-partners/s4-credit-limit-notice.service.js';
import {
  PRICE_FLOOR_OUTCOMES,
  buildPriceFloorNoticeBody,
  describeViolationForAudit,
  findPriceFloorViolations,
  resolveMaxDiscountPercent,
} from '#domain/prices/s4-price-floor-notice.service.js';
import {
  LIST_PRICE_SKIP_REASONS,
  adjustListPriceForLine,
  collectListPriceRates,
} from '#domain/prices/s4-price-floor-list-price.service.js';
import { SCALE_REASONS } from '#domain/prices/s4-price-scale.service.js';
import { RATE_PIVOT_CURRENCY } from '#domain/currency/price-currency-conversion.service.js';

// Dead in production since composition always passes an explicit factory (see
// webhook-processing.composition.js). Kept only as a defensive default for direct
// construction, e.g. tests that don't go through composition: it keeps the payload
// byte-for-byte identical to what the adapter built before payload strategies existed.
// Materials of the S/4 quotation payload that were sent with price 0 (the price travels as the
// first pricing element of the item). Only what was really sent counts: an item without a pricing
// element lets SAP decide the price, so it is never reported.
function findZeroPricedMaterials(quotationPayload) {
  const items = Array.isArray(quotationPayload?.to_Item) ? quotationPayload.to_Item : [];

  return [...new Set(items
    .filter((item) => {
      const rate = item?.to_PricingElement?.[0]?.ConditionRateValue;

      return rate !== undefined && rate !== null && rate !== '' && Number(rate) === 0;
    })
    .map((item) => toNonEmptyString(item?.Material))
    .filter(Boolean))];
}

function createDefaultBusinessPartnerPayloadStrategyFactory() {
  return new BusinessPartnerPayloadStrategyFactory({
    legacyStrategy: new LegacyWhitelistBusinessPartnerPayloadStrategy(),
    fullMappedStrategy: new FullMappedBusinessPartnerPayloadStrategy(),
  });
}

// Dead in production since composition always passes createSalesDocumentStrategy (see
// webhook-processing.composition.js), which knows how to build the real S/4 trio too.
// Kept only as a defensive default for direct construction (tests that build this class
// without composition). This use case lives under application/, so it may NOT import
// createSalesDocumentStrategy or the S/4 infrastructure adapters directly -- that would
// cross the hexagonal boundary application/ is not allowed to cross (only composition may
// wire infrastructure in; see tests/unit/architecture/hexagonalBoundaries.test.js). This
// fallback therefore always builds the B1 trio out of pieces application/domain already
// own, calling the exact same resolveBusinessPartnerForDocument / buildQuotationPayload /
// quotationAdapter.createQuotation this file called directly before this task, so existing
// callers that never inject a factory keep their byte-for-byte behavior.
//
// Para S/4 NO hay trío que armar desde acá (sus tres piezas viven en infraestructura), así que
// falla diciéndolo. Devolver el trío de B1 ignorando el sabor daba un HÍBRIDO: builder de
// Business One, cero posiciones (el caso de uso fuerza `documentLines: []` para S/4) y el
// documento persistido con el vocabulario de S/4. Esa mezcla es exactamente lo que el trío
// existe para impedir, y en silencio se veía como una ejecución exitosa.
function createDefaultSalesDocumentStrategyFactory({ sapFlavor, deps }) {
  if (normalizeSapFlavor(sapFlavor) === SAP_FLAVORS.S4) {
    throw new Error(
      'ProcessHubspotCreateQuotation no puede armar el trío de S/4 por defecto: inyectá createSalesDocumentStrategy desde la composición (webhook-processing.composition.js)'
    );
  }

  return {
    documentBusinessPartnerResolver: new B1DocumentBusinessPartnerResolver({
      hubspotWebhookAdapter: deps.hubspotWebhookAdapter,
      runtimeRepository: deps.runtimeRepository,
      webhookReferenceRepository: deps.webhookReferenceRepository,
      businessPartnerPayloadStrategyFactory: deps.businessPartnerPayloadStrategyFactory,
      logger: deps.logger,
    }),
    salesDocumentBuilder: { buildQuotationPayload },
    salesDocumentAdapter: {
      createQuotation: (args) => deps.quotationAdapter.createQuotation(args),
    },
  };
}

// Mismo motivo que arriba: reflejan los defaults reales de S4SalesDocumentConfigRepository /
// WarehouseStockConfigRepository (infraestructura) sin importar esos archivos. Nunca corren en
// producción -- composición siempre inyecta las instancias reales.
function createDefaultSalesDocumentConfigRepository() {
  return {
    async getSalesDocumentConfig() {
      return {
        quotationType: null,
        salesOrganization: null,
        distributionChannel: null,
        division: null,
        salesPersonPartnerFunction: null,
        priceConditionType: null,
      };
    },
  };
}

function createDefaultWarehouseStockConfigRepository() {
  return {
    async getWarehouseStockConfig() {
      return { rawFields: null };
    },
  };
}

function sentItemNumber(item) {
  const raw = toNonEmptyString(item?.SalesQuotationItem);
  const number = raw === null ? null : Number(raw);
  return Number.isFinite(number) ? number : null;
}

// What the create response (or, failing that, the one quotation read) says about SAP's own credit
// check on the quotation. Undefined when the entity does not carry the field at all.
function readCreditCheckStatus(entity) {
  return entity && typeof entity === 'object' && Object.hasOwn(entity, 'TotalCreditCheckStatus')
    ? (entity.TotalCreditCheckStatus ?? null)
    : undefined;
}

function readQuotationTotals(entity) {
  return {
    amountCents: toCents(entity?.TotalNetAmount),
    currency: toNonEmptyString(entity?.TransactionCurrency)?.toUpperCase() ?? null,
  };
}

// The HubSpot token that reaches this use case is only set when the business partner resolver had
// to write customer ids back; for an existing customer it is null. The notices need a token to
// write their note, so they ask for it through this provider: it returns the token that already
// came, or requests one (once, shared by both notices, and only when a note is actually going to
// be written). A failure is remembered, so the second notice does not retry, and each notice
// records it in its own audit instead of throwing.
function createNoticeTokenProvider({ token, hubspotWebhookAdapter, tenantModels, hubspotCredentials }) {
  let pending = null;

  return () => {
    if (token) {
      return Promise.resolve(token);
    }
    if (!pending) {
      pending = Promise.resolve().then(() => hubspotWebhookAdapter.getAccessToken({
        tenantModels,
        hubspotCredentials,
      }));
    }
    return pending;
  };
}

// Resolves the token for a notice. Returns { token } or { error } and never throws.
async function resolveNoticeToken(getToken) {
  try {
    return { token: typeof getToken === 'function' ? await getToken() : null };
  } catch (error) {
    return { error: error?.message ?? String(error) };
  }
}

// Credit limit notice (opt-in `s4SalesDocument.creditLimitNotice`, S/4 only). Runs after the
// quotation is created AND its SapDocumentLink is saved. It NEVER throws and never blocks: any
// failure (SAP read, exchange rate, note) is logged and written to
// `auditTrail.response_SAP.creditLimitNotice`, and the quotation stays valid.
//
// Compared amount: the create response's TotalNetAmount, SAP's NET value (before tax); verified
// only on a zero-tax quotation. If the response lacks the amount or the currency, ONE read of the
// quotation is made, and only for customers that do have a credit account.
async function runCreditLimitNotice({
  settings,
  reader,
  notify,
  quotationResponse,
  cardCode,
  dealId,
  getToken,
  tenantModels,
  tenantKey,
  auditTrail,
  logger,
}) {
  const createStatus = readCreditCheckStatus(quotationResponse);
  // Recorded always, so the team can see whether SAP runs its own credit check on quotations.
  const audit = {
    outcome: null,
    noteWritten: false,
    totalCreditCheckStatus: createStatus ?? null,
    totalCreditCheckStatusSource: createStatus === undefined ? 'not_in_create_response' : 'create_response',
  };
  let stage = 'exposure';

  auditTrail.response_SAP.creditLimitNotice = audit;

  try {
    if (!settings.creditSegment) {
      audit.outcome = 'skipped_no_segment';
      logger.warn?.({
        msg: 'S/4 credit limit notice not applied: creditLimitNotice.creditSegment is missing',
        dealId,
      });
      return;
    }

    if (!reader || typeof notify !== 'function') {
      audit.outcome = 'skipped_not_wired';
      logger.warn?.({ msg: 'S/4 credit limit notice not applied: reader or notifier is not wired', dealId });
      return;
    }

    const exposureRows = await reader.readCreditExposure({ cardCode, creditSegment: settings.creditSegment });
    const figures = readCreditExposureFigures(exposureRows);

    if (figures.outcome !== 'ok') {
      audit.outcome = figures.outcome;
      if (figures.rows) {
        audit.rows = figures.rows;
      }
      if (figures.outcome !== 'no_credit_account') {
        logger.warn?.({ msg: `S/4 credit limit notice not applied: ${figures.outcome}`, dealId, cardCode });
      }
      return;
    }

    let { amountCents, currency } = readQuotationTotals(quotationResponse);

    if (amountCents === null || currency === null) {
      stage = 'quotation_read';
      const quotationId = toNonEmptyString(quotationResponse?.DocumentNumber ?? quotationResponse?.DocEntry);
      const totals = quotationId ? await reader.readQuotationTotals({ quotationId }) : null;
      const readStatus = readCreditCheckStatus(totals);

      ({ amountCents, currency } = readQuotationTotals(totals));
      if (createStatus === undefined && readStatus !== undefined) {
        audit.totalCreditCheckStatus = readStatus;
        audit.totalCreditCheckStatusSource = 'quotation_read';
      }
    }

    if (amountCents === null || currency === null) {
      audit.outcome = 'amount_unavailable';
      logger.warn?.({ msg: 'S/4 credit limit notice not applied: the quotation amount or currency is unknown', dealId });
      return;
    }

    audit.amount = centsToDecimalString(amountCents);
    audit.currency = currency;
    audit.segmentCurrency = figures.currency;
    audit.limit = centsToDecimalString(figures.limitCents);
    audit.used = centsToDecimalString(figures.usedCents);
    audit.available = centsToDecimalString(figures.availableCents);

    let exchangeRate = null;
    if (currency !== figures.currency) {
      stage = 'exchange_rate';
      exchangeRate = parseExchangeRate(await reader.readExchangeRate({
        sourceCurrency: currency,
        targetCurrency: figures.currency,
      }));

      if (!exchangeRate) {
        audit.outcome = 'exchange_rate_unavailable';
        logger.warn?.({
          msg: 'S/4 credit limit notice not applied: no usable exchange rate in SAP',
          dealId,
          sourceCurrency: currency,
          targetCurrency: figures.currency,
        });
        return;
      }

      audit.exchangeRate = exchangeRate.rate;
      audit.exchangeRateDate = exchangeRate.date;
    }

    const evaluation = evaluateCreditLimit({ figures, amountCents, currency, rate: exchangeRate?.rate });

    if (evaluation.converted) {
      audit.amountInSegmentCurrency = centsToDecimalString(evaluation.amountInSegmentCents);
    }

    if (!evaluation.exceeds) {
      audit.outcome = 'not_exceeded';
      return;
    }

    audit.exceedsBy = centsToDecimalString(evaluation.excessCents);
    stage = 'note';

    const resolvedToken = await resolveNoticeToken(getToken);
    if (resolvedToken.error !== undefined) {
      audit.outcome = 'token_unavailable';
      audit.error = resolvedToken.error;
      logger.error?.({
        msg: 'S/4 credit limit notice not written: the HubSpot token could not be obtained; the quotation is not affected',
        dealId,
        error: resolvedToken.error,
      });
      return;
    }

    const result = await notify({
      tenantModels,
      tenantKey,
      token: resolvedToken.token,
      dealId,
      body: buildCreditLimitNoticeBody({
        quotationNumber: quotationResponse?.DocumentNumber ?? quotationResponse?.DocEntry ?? null,
        figures,
        amountCents,
        currency,
        evaluation,
        exchangeRate,
      }),
    });

    audit.noteWritten = result?.written === true;
    audit.outcome = audit.noteWritten ? 'notified' : 'note_not_written';
    if (!audit.noteWritten) {
      audit.noteReason = result?.reason ?? 'unknown';
    }
  } catch (error) {
    audit.outcome = 'failed';
    audit.stage = stage;
    audit.error = error?.message ?? String(error);
    logger.error?.({
      msg: 'S/4 credit limit notice failed; the quotation is not affected',
      dealId,
      stage,
      error: audit.error,
    });
  }
}

// Price floor notice with the price sync options of `s4PriceList` on (`quantityScales`,
// `currencyConversion`): the list price of each line is adjusted exactly like the sync priced it,
// tier first and conversion second (the maximum discount is applied afterwards by the floor check).
// Returns the `adjustListPrice` hook of findPriceFloorViolations, or null when both options are off
// (then nothing is read and nothing changes). It never throws: a failed rate read or a missing,
// invalid or stale rate leaves that line out of the comparison, as before the conversion existed.
async function buildFloorListPriceAdjuster({
  priceListOptions, listPrices, items, headerCurrency, exchangeRateReader, now, audit, logger, dealId,
}) {
  const quantityScales = priceListOptions?.quantityScales === true;
  const conversionOptions = priceListOptions?.currencyConversion ?? null;

  if (!quantityScales && !conversionOptions) {
    return null;
  }

  let conversion = null;

  if (conversionOptions) {
    const lineCurrencyOf = (item) => toNonEmptyString(item?.to_PricingElement?.[0]?.ConditionCurrency)
      ?? toNonEmptyString(headerCurrency);
    const pairs = items
      .filter((item) => listPrices?.[toNonEmptyString(item?.Material)])
      .map((item) => [listPrices[toNonEmptyString(item.Material)].currency, lineCurrencyOf(item)]);
    const readerAvailable = typeof exchangeRateReader?.readExchangeRate === 'function';

    if (!readerAvailable) {
      logger.warn?.({
        msg: 'S/4 price floor notice: the exchange rate reader is not wired; lines in another currency are not compared',
        dealId,
        reason: LIST_PRICE_SKIP_REASONS.RATE_READER_MISSING,
      });
    }

    const rates = readerAvailable
      ? await collectListPriceRates({
        pairs,
        readRate: (args) => exchangeRateReader.readExchangeRate(args),
        pivotCurrency: RATE_PIVOT_CURRENCY,
        onError: ({ currency, error }) => logger.warn?.({
          msg: 'S/4 price floor notice: the exchange rate could not be read; lines in that currency are not compared',
          dealId,
          currency,
          error: error?.message ?? String(error),
        }),
      })
      : {};

    conversion = { rates, now, maxAgeDays: conversionOptions.maxRateAgeDays ?? null };
  }

  audit.listPriceAdjustments = [];

  return ({ listPrice, item, lineCurrency, material }) => {
    const quantity = toNonEmptyString(item?.RequestedQuantity) ? normalizeNumber(item.RequestedQuantity, null) : null;
    const result = adjustListPriceForLine({
      listPrice, quantity, lineCurrency, quantityScales, conversion,
    });
    const entry = { material };

    if (quantityScales) {
      entry.scaleReason = result.scaleReason;

      const context = { dealId, material, quantity, reason: result.scaleReason };

      if (result.scaleReason === SCALE_REASONS.APPLIED || result.scaleReason === SCALE_REASONS.BELOW_FIRST_TIER) {
        logger.info?.({ msg: 'S/4 price floor notice: list price by quantity scale', ...context });
      } else if (result.scaleReason === SCALE_REASONS.NO_SCALE) {
        logger.debug?.({ msg: 'S/4 price floor notice: the record has no quantity scale', ...context });
      } else {
        logger.warn?.({
          msg: 'S/4 price floor notice: the quantity scale is not usable; the record list price is kept',
          ...context,
        });
      }
    }

    if (conversion && !result.listPrice) {
      entry.skipped = LIST_PRICE_SKIP_REASONS.NO_USABLE_RATE;
      logger.warn?.({
        msg: 'S/4 price floor notice: no usable exchange rate; the line is not compared',
        dealId,
        material,
        fromCurrency: listPrice?.currency ?? null,
        toCurrency: lineCurrency,
        maxRateAgeDays: conversion.maxAgeDays,
        reason: LIST_PRICE_SKIP_REASONS.NO_USABLE_RATE,
      });
    } else if (result.conversion) {
      entry.conversion = result.conversion;
    }

    audit.listPriceAdjustments.push(entry);

    return result.listPrice;
  };
}

// Price floor notice (opt-in `s4SalesDocument.priceFloorNotice`, S/4 only). Runs after the quotation
// is created AND its SapDocumentLink is saved, like the credit limit notice, and like it NEVER
// throws and never blocks: any failure (SAP read, note) is logged and written to
// `auditTrail.response_SAP.priceFloorNotice`, and the quotation stays valid.
//
// Without a usable percentage (neither general nor for the sales organization) it does nothing,
// not even a SAP read, and logs it. Only lines that were sent with a price are looked up.
async function runPriceFloorNotice({
  settings,
  listPriceReader,
  exchangeRateReader = null,
  now = () => new Date(),
  notify,
  quotationResponse,
  quotationPayload,
  lineItems,
  cardCode,
  salesArea,
  priceConditionType,
  dealId,
  getToken,
  tenantModels,
  tenantKey,
  auditTrail,
  logger,
}) {
  const audit = { outcome: null, noteWritten: false };
  let stage = 'list_prices';

  auditTrail.response_SAP.priceFloorNotice = audit;

  try {
    const maxDiscountPercent = resolveMaxDiscountPercent({
      settings,
      salesOrganization: salesArea.salesOrganization,
    });

    if (maxDiscountPercent === null) {
      audit.outcome = PRICE_FLOOR_OUTCOMES.NO_PERCENT;
      logger.warn?.({
        msg: 'S/4 price floor notice not applied: no maximum discount percentage is configured',
        dealId,
        salesOrganization: salesArea.salesOrganization ?? null,
      });
      return;
    }

    if (typeof listPriceReader?.resolveListPrices !== 'function' || typeof notify !== 'function') {
      audit.outcome = PRICE_FLOOR_OUTCOMES.NOT_WIRED;
      logger.warn?.({ msg: 'S/4 price floor notice not applied: list price reader or notifier is not wired', dealId });
      return;
    }

    audit.maxDiscountPercent = maxDiscountPercent;

    const items = Array.isArray(quotationPayload?.to_Item) ? quotationPayload.to_Item : [];
    const materials = [...new Set(items
      .filter((item) => item?.to_PricingElement?.[0])
      .map((item) => toNonEmptyString(item.Material))
      .filter(Boolean))];

    if (materials.length === 0) {
      audit.outcome = PRICE_FLOOR_OUTCOMES.NOTHING_TO_COMPARE;
      return;
    }

    const { listPricesByMaterial, warnings, priceListOptions } = await listPriceReader.resolveListPrices({
      tenantModels,
      customer: cardCode,
      salesOrganization: salesArea.salesOrganization,
      distributionChannel: salesArea.distributionChannel,
      dealCurrency: salesArea.currency,
      conditionType: priceConditionType,
      materials,
    });

    if (Array.isArray(warnings) && warnings.length > 0) {
      audit.warnings = warnings;
      logger.warn?.({ msg: 'S/4 price floor notice: some list prices could not be read', dealId, warnings });
    }

    const headerCurrency = quotationPayload?.TransactionCurrency ?? salesArea.currency;
    const adjustListPrice = await buildFloorListPriceAdjuster({
      priceListOptions,
      listPrices: listPricesByMaterial,
      items,
      headerCurrency,
      exchangeRateReader,
      now: now(),
      audit,
      logger,
      dealId,
    });

    const violations = findPriceFloorViolations({
      items,
      lineItems,
      listPrices: listPricesByMaterial,
      maxDiscountPercent,
      headerCurrency,
      ...(adjustListPrice ? { adjustListPrice } : {}),
    });

    audit.listPricesFound = Object.keys(listPricesByMaterial ?? {}).length;

    if (violations.length === 0) {
      audit.outcome = PRICE_FLOOR_OUTCOMES.WITHIN_FLOOR;
      return;
    }

    audit.belowMinimum = violations.map(describeViolationForAudit);
    stage = 'note';

    const resolvedToken = await resolveNoticeToken(getToken);
    if (resolvedToken.error !== undefined) {
      audit.outcome = 'token_unavailable';
      audit.error = resolvedToken.error;
      logger.error?.({
        msg: 'S/4 price floor notice not written: the HubSpot token could not be obtained; the quotation is not affected',
        dealId,
        error: resolvedToken.error,
      });
      return;
    }

    const result = await notify({
      tenantModels,
      tenantKey,
      token: resolvedToken.token,
      dealId,
      body: buildPriceFloorNoticeBody({
        quotationNumber: quotationResponse?.DocumentNumber ?? quotationResponse?.DocEntry ?? null,
        violations,
        maxDiscountPercent,
      }),
    });

    audit.noteWritten = result?.written === true;
    audit.outcome = audit.noteWritten ? PRICE_FLOOR_OUTCOMES.NOTIFIED : PRICE_FLOOR_OUTCOMES.NOTE_NOT_WRITTEN;
    if (!audit.noteWritten) {
      audit.noteReason = result?.reason ?? 'unknown';
    }
  } catch (error) {
    audit.outcome = PRICE_FLOOR_OUTCOMES.FAILED;
    audit.stage = stage;
    audit.error = error?.message ?? String(error);
    logger.error?.({
      msg: 'S/4 price floor notice failed; the quotation is not affected',
      dealId,
      stage,
      error: audit.error,
    });
  }
}

export class ProcessHubspotCreateQuotation {
  constructor({
    runtimeRepository,
    sapOrderAdapter,
    sapQuotationAdapter,
    hubspotWebhookAdapter,
    webhookReferenceRepository,
    sapDocumentLinkRepository,
    businessPartnerPayloadStrategyFactory = createDefaultBusinessPartnerPayloadStrategyFactory(),
    salesDocumentStrategyFactory = createDefaultSalesDocumentStrategyFactory,
    salesDocumentConfigRepository = createDefaultSalesDocumentConfigRepository(),
    warehouseStockConfigRepository = createDefaultWarehouseStockConfigRepository(),
    buildWebhookSyncErrorEntry,
    buildErrorResponseSnapshot,
    buildWebhookSapAudit,
    createSapCallRecorder = createNoopSapCallRecorder,
    // Writes the credit limit notice on the deal; only used when the tenant turned it on.
    notifyCreditLimitNotice = null,
    // Writes the price floor notice on the deal; only used when the tenant turned it on.
    notifyPriceFloorNotice = null,
    // Clock for the rate age limit of the price floor notice (only used with the conversion on).
    dateProvider = () => new Date(),
    logger = { warn: () => {} },
  }) {
    this.dateProvider = dateProvider;
    this.createSapCallRecorder = createSapCallRecorder;
    this.notifyCreditLimitNotice = notifyCreditLimitNotice;
    this.notifyPriceFloorNotice = notifyPriceFloorNotice;
    this.runtimeRepository = runtimeRepository;
    this.sapOrderAdapter = sapOrderAdapter;
    this.sapQuotationAdapter = sapQuotationAdapter;
    this.hubspotWebhookAdapter = hubspotWebhookAdapter;
    this.webhookReferenceRepository = webhookReferenceRepository;
    this.sapDocumentLinkRepository = sapDocumentLinkRepository;
    this.businessPartnerPayloadStrategyFactory = businessPartnerPayloadStrategyFactory;
    this.salesDocumentStrategyFactory = salesDocumentStrategyFactory;
    this.salesDocumentConfigRepository = salesDocumentConfigRepository;
    this.warehouseStockConfigRepository = warehouseStockConfigRepository;
    this.buildWebhookSyncErrorEntry = buildWebhookSyncErrorEntry;
    this.buildErrorResponseSnapshot = buildErrorResponseSnapshot;
    this.buildWebhookSapAudit = buildWebhookSapAudit;
    this.logger = logger;
  }

  async execute({ event, tenantModels, tenantId, tenantKey, portalId }) {
    const {
      payload,
      deal,
      company,
      contact,
      lineItems,
      contactEmployees,
      bpAddress,
      addressExtension,
    } = resolveEventPayload(event);
    const WebhookEvent = tenantModels?.WebhookEvent;
    const SapDocumentLink = tenantModels?.SapDocumentLink;
    const companyExists = Boolean(company);
    const contactExists = Boolean(contact);
    const dealId = toNonEmptyString(deal?.hs_object_id);
    const sapCallRecorder = this.createSapCallRecorder();
    const auditTrail = createDocumentAuditTrail(payload, 'quotation', sapCallRecorder.calls);
    const sapOrderAdapter = sapCallRecorder.wrap(this.sapOrderAdapter);
    let quotationResponse = null;
    let cardCode = null;
    // Facts for the seller failure note (S/4 only, read by the failure notifier when the tenant
    // turned it on; they change nothing otherwise).
    let isS4Flavor = false;
    let resolvedCustomer = null;

    try {
      const context = await this.runtimeRepository.resolveRuntimeContext({
        tenantModels,
        payload,
        tenantId,
        tenantKey,
        portalId,
      });
      context.tenantModels = tenantModels;
      isS4Flavor = context.sapFlavor === SAP_FLAVORS.S4;

      const { mappings, sapConfig, hubspotCredentials, taxCodes, miscPriceCalculationConfig, discountConfig } = context;

      // El trío se arma UNA vez por ejecución: resolver, builder y adapter tienen que hablar
      // el mismo modelo. El quotationAdapter que se le pasa va ya envuelto por el grabador,
      // que es lo que preserva la auditoría que antes daba el wrap suelto de más arriba.
      const {
        documentBusinessPartnerResolver,
        salesDocumentBuilder,
        salesDocumentAdapter,
        quotationUnitResolver,
        creditExposureReader,
        exchangeRateReader,
      } = this.salesDocumentStrategyFactory({
          sapFlavor: context.sapFlavor,
          sapConfig,
          sapCallRecorder,
          deps: {
            quotationAdapter: sapCallRecorder.wrap(this.sapQuotationAdapter),
            hubspotWebhookAdapter: this.hubspotWebhookAdapter,
            runtimeRepository: this.runtimeRepository,
            webhookReferenceRepository: this.webhookReferenceRepository,
            businessPartnerPayloadStrategyFactory: this.businessPartnerPayloadStrategyFactory,
            salesDocumentConfigRepository: this.salesDocumentConfigRepository,
            logger: this.logger,
          },
        });

      // Idempotency: do not create a second quotation for the same deal.
      const existingLink = await this.sapDocumentLinkRepository.findByDeal({
        SapDocumentLink,
        hubspotCredentialId: hubspotCredentials._id,
        dealId,
        documentType: 'quotation',
      });

      if (existingLink) {
        this.logger.info?.({
          msg: 'Quotation already exists for deal, skipping creation',
          dealId,
          sapDocEntry: existingLink.sapDocEntry,
        });
        auditTrail.skipped = {
          reason: 'quotation_already_exists',
          sapDocEntry: existingLink.sapDocEntry ?? null,
          sapDocNum: existingLink.sapDocNum ?? null,
        };
        return {
          cardCode: existingLink.cardCode,
          docEntry: existingLink.sapDocEntry,
          docNum: existingLink.sapDocNum,
          dealId,
          sapAudit: this.buildWebhookSapAudit(auditTrail),
        };
      }

      // El área de ventas se resuelve ANTES del alta del cliente: el deep create de S/4 registra
      // al cliente en esa área, y resolverla después dejaría al cliente nuevo en un área distinta
      // de la del documento (SAP rechazaría la oferta con "cliente no existe en el área de
      // ventas"). mappedDeal se calcula acá (antes se calculaba más abajo) porque salesArea lo
      // necesita; se reutiliza sin recalcular en la construcción del payload, más abajo.
      const mappedDeal = mapHubspotToSapFields(
        deal || {},
        mappings.dealOrdersQuotationsMappings,
        { logger: this.logger }
      );
      const salesDocumentConfig = await this.salesDocumentConfigRepository
        .getSalesDocumentConfig({ tenantModels });

      // Los CUATRO campos de cabecera obligatorios de S/4 se validan juntos y ANTES de resolver
      // al cliente. El área de ventas ya se validaba antes del alta, pero la clase de documento
      // solo la miraba el builder, que corre DESPUÉS: a un tenant al que solo le faltara ese
      // dato se le creaba el socio de negocio en el maestro de clientes de SAP y recién ahí
      // fallaba, con un error permanente y sin reintento, dejando un cliente huérfano por
      // intento. Es la MISMA función que usa el builder, no una segunda comprobación.
      // Opt-in salesPersonCheck: the salesperson is resolved here once and reused below, so the
      // OwnerMapping is not read twice. Off, the lookup stays where it was.
      let checkedSalesPerson = null;
      if (context.sapFlavor === SAP_FLAVORS.S4) {
        const requiredHeaderFields = resolveS4RequiredHeaderFields({
          mappedDealFields: mappedDeal,
          salesDocumentConfig,
        });
        assertS4QuotationValidity({
          mappedDealFields: mappedDeal,
          validityCheck: salesDocumentConfig.validityCheck,
        });
        // Opt-in: still before the customer is created or extended and before SAP is called.
        assertS4ExportIncoterm({
          mappedDealFields: mappedDeal,
          incotermCheck: salesDocumentConfig.incotermCheck,
          salesOrganization: requiredHeaderFields.SalesOrganization,
          distributionChannel: requiredHeaderFields.DistributionChannel,
        });
        if (salesDocumentConfig.salesPersonCheck?.enabled === true) {
          checkedSalesPerson = await resolveDocumentSalesPerson({
            runtimeRepository: this.runtimeRepository,
            tenantModels,
            deal,
            hubspotCredentials,
            logger: this.logger,
          });
          assertS4SalesPerson({ salesPersonCheck: salesDocumentConfig.salesPersonCheck, ...checkedSalesPerson });
        }
      }

      // Misma precedencia mapeo -> default que aplica el builder, resuelta por la misma
      // función: en B1 este objeto no lo mira nadie (el resolver de B1 lo ignora).
      const salesArea = {
        salesOrganization: resolveS4HeaderFieldValue(mappedDeal, salesDocumentConfig.salesOrganization, 'SalesOrganization'),
        distributionChannel: resolveS4HeaderFieldValue(mappedDeal, salesDocumentConfig.distributionChannel, 'DistributionChannel'),
        division: resolveS4HeaderFieldValue(mappedDeal, salesDocumentConfig.division, 'OrganizationDivision'),
        // Used when an existing customer is extended to this sales area.
        currency: toNonEmptyString(mappedDeal?.TransactionCurrency),
      };

      // Built BEFORE the Business Partner step: a malformed object fails here, so it never
      // leaves an orphan customer behind in SAP. The rows are read only when the workflow
      // actually sent the object, so a tenant that does not use the feature never pays for the
      // query. Null when there is nothing to send, and the S/4 builder ignores it.
      const sapAddressExtension = addressExtension === null
        ? null
        : buildAddressExtension({
          source: addressExtension,
          streetMaxLength: await this.runtimeRepository.resolveAddressStreetMaxLength(tenantModels),
          mappings: await this.runtimeRepository.resolveAddressExtensionMappings({
            tenantModels,
            hubspotCredentialId: hubspotCredentials._id,
          }),
        });

      const businessPartner = await documentBusinessPartnerResolver.findOrCreateForDocument({
        sapOrderAdapter,
        WebhookEvent,
        eventId: event?._id,
        payload,
        company,
        contact,
        companyExists,
        contactExists,
        contactEmployees,
        bpAddress,
        context,
        auditTrail,
        salesArea,
      });
      cardCode = businessPartner.cardCode;
      resolvedCustomer = {
        state: businessPartner.businessPartnerResult?.created === true ? 'created' : 'existing',
        cardCode,
      };
      const {
        contactEmployeeResult,
        contactEmployeeFailures,
        hubspotToken,
        dealContactIsContactEmployee,
        contactIsBusinessPartner,
      } = businessPartner;

      // En S/4 las posiciones las arma el propio builder desde los lineItems crudos; mapDocumentLines
      // es exclusivamente de B1 (su forma de línea no significa nada para el builder de S/4).
      const documentLines = context.sapFlavor === SAP_FLAVORS.S4 ? [] : mapDocumentLines({
        lineItems,
        productMappings: mappings.productMappings,
        lineMappings: mappings.productOrdersQuotationsMappings,
        taxCodes,
        miscPriceCalculationConfig,
        discountConfig,
        logger: this.logger,
      });
      const slpCode = await resolveDocumentSlpCode({
        runtimeRepository: this.runtimeRepository,
        tenantModels,
        deal,
        hubspotCredentials,
        logger: this.logger,
      });
      // Digitador. Devuelve null salvo que el tenant tenga el mapeo DocumentsOwner en su
      // contexto deal/orders-quotations, asi que los demas tenants no cambian de payload.
      const documentsOwner = await resolveDocumentsOwnerCode({
        runtimeRepository: this.runtimeRepository,
        tenantModels,
        deal,
        dealMappings: mappings.dealOrdersQuotationsMappings,
        hubspotCredentials,
        logger: this.logger,
      });
      const { rawFields: warehouseFields } = await this.warehouseStockConfigRepository
        .getWarehouseStockConfig({ tenantModels });
      const groupCodeDefaults = await this.runtimeRepository.resolveGroupCodeDefaults(tenantModels);
      // resolveDocumentSlpCode exige un entero (correcto para el SlpCode de B1) y por eso no
      // sirve para el Personnel Number de S/4, que puede traer ceros a la izquierda o no ser
      // numérico. La lectura extra solo corre en el camino de S/4.
      const salesPersonId = checkedSalesPerson
        ? checkedSalesPerson.salesPersonId
        : context.sapFlavor === SAP_FLAVORS.S4
        ? await resolveDocumentSalesPersonId({
          runtimeRepository: this.runtimeRepository,
          tenantModels,
          deal,
          hubspotCredentials,
          logger: this.logger,
        })
        : null;

      // Opt-in units (priceUnit / quantityUnit): null, and no SAP read, when both are off.
      const unitContext = context.sapFlavor === SAP_FLAVORS.S4
        ? await resolveS4QuotationUnitContext({
          resolver: quotationUnitResolver,
          salesDocumentConfig,
          tenantModels,
          customer: cardCode,
          salesOrganization: salesArea.salesOrganization,
          distributionChannel: salesArea.distributionChannel,
          dealCurrency: salesArea.currency,
          lineItems,
          productMappings: mappings.productMappings,
          logger: this.logger,
          auditTrail,
        })
        : null;

      // Un solo objeto de argumentos con las claves de los dos flavors: cada builder
      // desestructura lo suyo e ignora el resto, igual que ya hacen las funciones de
      // order-builder.service.js con sus parámetros opcionales. Así el caso de uso no necesita
      // un `if` de flavor para construir el payload.
      const quotationPayload = salesDocumentBuilder.buildQuotationPayload({
        // B1
        cardCode,
        documentLines,
        slpCode,
        documentsOwner,
        paymentGroupCode: resolvePaymentGroupCode({ mappedDeal, groupCodeDefaults }),
        mappedDealFields: mappedDeal,
        addressExtension: sapAddressExtension,
        // S/4
        soldToParty: cardCode,
        lineItems,
        productMappings: mappings.productMappings,
        lineMappings: mappings.productOrdersQuotationsMappings,
        salesDocumentConfig,
        warehouseFields: Array.isArray(warehouseFields) ? warehouseFields : [],
        salesPersonId,
        deal,
        unitContext,
        logger: this.logger,
      });
      auditTrail.payload_SAP.quotation = quotationPayload;

      quotationResponse = await salesDocumentAdapter.createQuotation({
        sapConfig,
        quotationPayload,
      });
      auditTrail.response_SAP.quotation = quotationResponse;

      // En S/4 `documentLines` es [] (el builder arma las posiciones desde lineItems crudos), así
      // que sin esta proyección buildSapDocumentLinkLines caería siempre a sus valores de
      // respaldo: warehouseCode terminaría guardando el value crudo de HubSpot (p.ej.
      // 'mqgt_0008_stock') en vez del código de bodega de SAP, y las actualizaciones/conversiones
      // posteriores leen ese campo esperando vocabulario de SAP en los dos flavors. Se proyecta
      // desde `to_Item`, que quedó alineado por índice con `lineItems` al construirse (un item por
      // lineItem, mismo orden, sin saltos). El camino de B1 no cambia: sigue recibiendo el mismo
      // array `documentLines` de siempre.
      const linkDocumentLines = context.sapFlavor === SAP_FLAVORS.S4
        ? (Array.isArray(quotationPayload.to_Item) ? quotationPayload.to_Item : []).map((item) => ({
          ItemCode: item.Material ?? null,
          Quantity: item.RequestedQuantity ?? null,
          // The unit price only travels as the price condition (to_PricingElement); without it
          // SAP resolves the price by itself and the stored price stays null (see below).
          UnitPrice: item.to_PricingElement?.[0]?.ConditionRateValue ?? null,
          WarehouseCode: item.Plant ?? null,
        }))
        : documentLines;

      const builtLinkLines = buildSapDocumentLinkLines({
        lineItems,
        documentLines: linkDocumentLines,
        responseLines: quotationResponse?.DocumentLines,
      });
      // buildSapDocumentLinkLines turns a missing price into 0 (Number(null)). On S/4 a missing
      // price means "SAP priced it", so the edit flow needs a real null to tell the two apart.
      const linkLines = context.sapFlavor === SAP_FLAVORS.S4
        ? builtLinkLines.map((line, index) => ({
          ...line,
          unitPrice: linkDocumentLines[index]?.UnitPrice == null ? null : line.unitPrice,
          // The S/4 create response carries no items, so the fallback above would store the array
          // index (0, 1, ...) while SAP numbers the items as sent ("000010" -> 10). The edit flow
          // matches link lines to SAP items by this number.
          sapLineNum: sentItemNumber(quotationPayload?.to_Item?.[index]) ?? line.sapLineNum,
        }))
        : builtLinkLines;

      await this.sapDocumentLinkRepository.create({
        SapDocumentLink,
        link: {
          portalId: toNonEmptyString(payload?.portalId || portalId),
          dealId,
          clientConfigId: hubspotCredentials.clientConfigId,
          hubspotCredentialId: hubspotCredentials._id,
          cardCode,
          documentType: 'quotation',
          sapObject: context.sapFlavor === SAP_FLAVORS.S4 ? 'A_SalesQuotation' : 'Quotations',
          sapDocEntry: quotationResponse?.DocEntry ?? null,
          sapDocNum: quotationResponse?.DocNum ?? null,
          ...(context.sapFlavor === SAP_FLAVORS.S4
            ? { sapDocumentNumber: quotationResponse?.DocumentNumber ?? null }
            : {}),
          // BaseType 23 es de B1: identifica la oferta como documento base de una conversión. En
          // S/4 no significa nada, y guardarlo haría creer que se puede convertir por ese camino.
          sapBaseType: context.sapFlavor === SAP_FLAVORS.S4 ? null : 23,
          status: 'created',
          lines: linkLines,
        },
      });

      // Opt-in credit limit notice. Placed right after the link is saved and BEFORE the HubSpot
      // write-back on purpose: from here on a retry of this event finds the link and returns early
      // (see "Idempotency" above), so the notice runs at most once per quotation, and a failing
      // write-back can neither repeat it nor lose it. It never throws.
      // Shared by both notices: no call at all unless one of them has a note to write.
      const getNoticeToken = createNoticeTokenProvider({
        token: hubspotToken,
        hubspotWebhookAdapter: this.hubspotWebhookAdapter,
        tenantModels,
        hubspotCredentials,
      });

      if (isS4Flavor && salesDocumentConfig.creditLimitNotice?.enabled === true) {
        await runCreditLimitNotice({
          settings: salesDocumentConfig.creditLimitNotice,
          reader: creditExposureReader,
          notify: this.notifyCreditLimitNotice,
          quotationResponse,
          cardCode,
          dealId,
          getToken: getNoticeToken,
          tenantModels,
          tenantKey,
          auditTrail,
          logger: this.logger,
        });
      }

      // Opt-in price floor notice, same placement and same guarantees as the credit limit notice
      // above (runs once per quotation, never throws, never blocks).
      if (isS4Flavor && salesDocumentConfig.priceFloorNotice?.enabled === true) {
        await runPriceFloorNotice({
          settings: salesDocumentConfig.priceFloorNotice,
          listPriceReader: quotationUnitResolver,
          exchangeRateReader,
          now: this.dateProvider,
          notify: this.notifyPriceFloorNotice,
          quotationResponse,
          quotationPayload,
          lineItems,
          cardCode,
          salesArea,
          priceConditionType: salesDocumentConfig.priceConditionType ?? null,
          dealId,
          getToken: getNoticeToken,
          tenantModels,
          tenantKey,
          auditTrail,
          logger: this.logger,
        });
      }

      const hubspotFinalResponses = await this.hubspotWebhookAdapter.updateAfterSap({
        tenantModels,
        hubspotCredentials,
        token: hubspotToken,
        payload,
        dealMappings: mappings.dealMappings,
        orderResponse: quotationResponse,
        cardCode,
        syncCompany: false,
        // A contact is written back when a ContactEmployee was created for it (B1) or when it
        // IS the customer business partner (S/4 contact-only deal): its idsap is the BP code.
        syncContact: contactExists && (contactEmployeeResult.created || Boolean(contactIsBusinessPartner)),
        contactEmployeeCode: resolveDealContactEmployeeCode({
          dealContactIsContactEmployee,
          internalCodes: contactEmployeeResult.internalCodes,
        }),
      });
      auditTrail.response_hubspot = mergeHubspotResponses(
        auditTrail.response_hubspot,
        hubspotFinalResponses
      );

      return {
        cardCode,
        docEntry: quotationResponse?.DocEntry ?? null,
        docNum: quotationResponse?.DocNum ?? null,
        dealId,
        contactEmployeeFailures,
        sapAudit: this.buildWebhookSapAudit(auditTrail),
      };
    } catch (error) {
      try {
        error.sapAudit = this.buildWebhookSapAudit(auditTrail);
      } catch {
        error.sapAudit = null;
      }

      if (isS4Flavor) {
        // Where the customer stands: what the resolver recorded if it failed half way, else the
        // customer the quotation step already had, else nothing was created.
        error.sellerNoteContext = {
          sapOrigin: sapCallRecorder.calls.some((call) => call?.ok === false
            && (call.error === error || call.error?.message === error?.message)),
          customer: error.sellerNoteCustomer ?? resolvedCustomer ?? { state: 'notCreated', cardCode: null },
          zeroPricedMaterials: findZeroPricedMaterials(auditTrail?.payload_SAP?.quotation),
        };
      }

      if (quotationResponse) {
        error.sapOrderCreated = true;
        error.sapOrderResult = {
          cardCode,
          docEntry: quotationResponse?.DocEntry ?? null,
          docNum: quotationResponse?.DocNum ?? null,
        };
      }

      error.syncLogWebhookErrors = [
        this.buildWebhookSyncErrorEntry({
          payloadHubspot: auditTrail.payload_Hubspot,
          payloadSap: auditTrail.payload_SAP,
          responseHubspot: auditTrail.response_hubspot,
          responseSap: {
            ...auditTrail.response_SAP,
            error: this.buildErrorResponseSnapshot(error),
          },
        }),
      ];

      throw error;
    }
  }
}

export default ProcessHubspotCreateQuotation;
