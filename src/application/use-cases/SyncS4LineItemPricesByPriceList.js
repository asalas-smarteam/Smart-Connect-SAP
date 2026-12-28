import { resolveS4PriceForMaterial } from '#domain/prices/s4-price-resolution.service.js';
import { resolveManualPrice } from '#domain/prices/manual-line-item-price.service.js';
import { buildLineItemPriceNoteBody } from '#domain/prices/lineItemPriceNote.service.js';
import { buildSellerPriceNote } from '#domain/prices/sellerPriceNote.service.js';
import {
  MISSING_ID_REASON,
  NO_PRICE_REASON,
  buildCurrencyMismatchReason,
  classifyPriceFailure,
} from '#domain/prices/price-note-reasons.service.js';
import {
  createSelectedWarehouseBatchLookup,
  listSelectedWarehouseBatchPropertyNames,
} from '#domain/batches/selected-warehouse-batch.service.js';
import { projectSelectedWarehouseBatchProperties } from '#domain/batches/projections/line-item-properties.projection.js';
import { createAutoStockLookup, listAutoStockPropertyNames } from '#domain/warehouses/auto-stock.service.js';
import {
  STOCK_NOTICE_KINDS,
  buildStockNoticeBody,
  buildStockNoticeSignature,
  isSapUnavailableError,
  buildPriceOutageSignature,
  buildPriceOutageStockLine,
} from '#domain/warehouses/stock-notice.service.js';
import {
  buildSelectedWarehouseStockKey,
  isWarehouseAllowedForPlants,
  resolvePlantsForSalesOrganization,
} from '#domain/warehouses/selected-warehouse-stock.service.js';
import { parseSelectedWarehouseValue } from '#domain/warehouses/selected-warehouse-value.service.js';
import { parseExchangeRate } from '#domain/currency/exchange-rate.service.js';
import {
  RATE_PIVOT_CURRENCY,
  convertPriceViaPivot,
  listRequiredRateCurrencies,
} from '#domain/currency/price-currency-conversion.service.js';
import { SCALE_REASONS, applyQuantityScale } from '#domain/prices/s4-price-scale.service.js';
import { normalizeNumber, toNonEmptyString } from '#shared/utils/string.utils.js';

// Valor que se escribe en `priceListProperty` cuando el precio NO salió de una lista de precios
// sino del default del producto (tablas 501/504, sin PriceListType). La propiedad se escribe
// SIEMPRE: si se dejaba sin escribir, la línea conservaba la etiqueta de la corrida anterior
// (decía `ZC`) al lado de un precio que no es de ZC. Está documentado en
// configuration_examples.md; si la propiedad del portal es un desplegable, hay que darle esta
// opción además de las listas.
export const PRODUCT_DEFAULT_PRICE_LIST_LABEL = 'PRODUCT_DEFAULT';

// Motivos por los que el negocio no se pudo valorizar, tal como los recibe la nota. Son códigos
// y no textos porque el texto vive en el dominio de la nota; acá sólo se clasifica.
export const PRICE_FAILURE_REASONS = Object.freeze({
  salesAreaMissing: 'salesAreaMissing',
  salesAreaNotFound: 'salesAreaNotFound',
});

function normalizeQuantity(value) {
  const normalized = normalizeNumber(value, 0);
  return normalized > 0 ? normalized : 1;
}

// Only with s4PriceList.preserveQuantity on: the quantity the seller typed, as is (0 and negative
// included), so the quotation send can reject it. null when it is not a number: the line is then
// written without touching its quantity.
function readSellerQuantity(value) {
  const text = String(value ?? '').trim();
  const number = Number(text);

  return text !== '' && Number.isFinite(number) ? number : null;
}

function roundCurrency(value) {
  return Math.round((normalizeNumber(value, 0) + Number.EPSILON) * 100) / 100;
}

function toSalesArea(row) {
  return {
    salesOrganization: toNonEmptyString(row?.SalesOrganization)?.toUpperCase() ?? null,
    distributionChannel: toNonEmptyString(row?.DistributionChannel) ?? null,
    division: toNonEmptyString(row?.Division)?.toUpperCase() ?? null,
  };
}

// Forma legible para los mensajes de error: son lo único que el operador ve cuando la config no
// calza, así que tienen que mostrar los dos lados de la comparación campo por campo.
function describeSalesArea(salesArea) {
  return [
    toNonEmptyString(salesArea?.salesOrganization)?.toUpperCase() ?? '(empty)',
    toNonEmptyString(salesArea?.distributionChannel) ?? '(empty)',
    toNonEmptyString(salesArea?.division)?.toUpperCase() ?? '(empty)',
  ].join('/');
}

function describeSalesAreaRows(rows) {
  return rows.map((row) => describeSalesArea(toSalesArea(row))).join(', ');
}

// El área de ventas la declara el NEGOCIO (`sales_organization` + `distribution_channel`), así
// que la consulta a SAP ya llega filtrada por ella y acá sólo queda validar el resultado. Antes
// esto desempataba entre las áreas del cliente con la config del tenant, y no podía funcionar:
// un cliente tiene hasta cinco áreas con listas distintas (100061: ZD en CPDO, ZC en DPDO, ZD en
// GPDO, ZD en MQDO, ZC en TMDO) y en qué organización se cotiza es una decisión comercial, no un
// dato deducible del maestro.
//
// `Customer + SalesOrganization + DistributionChannel` identifica una sola fila: verificado el
// 2026-08-24 sobre las 8974 filas del sistema, cero clientes con dos filas en el mismo org/canal
// y `Division` = `SC` en todas. El caso de más de una fila igual se contempla y falla explícito:
// si SAP cambia y aparece una segunda división, hay que enterarse en vez de elegir al azar.
function chooseSalesAreaRow(rows, { customer, salesOrganization, distributionChannel }) {
  if (rows.length === 0) {
    // Tipado y no reconocido por el texto: el llamador tiene que escribir ceros y una nota antes
    // de propagarlo, y parsear `error.message` para decidir eso es frágil.
    throw Object.assign(
      new Error(
        `Customer ${customer} is not registered in sales area`
        + ` ${salesOrganization}/${distributionChannel} in SAP`
      ),
      { salesAreaNotFound: true, finalOutcome: true }
    );
  }

  if (rows.length === 1) {
    return rows[0];
  }

  throw Object.assign(
    new Error(
      `Customer ${customer} has ${rows.length} rows in sales area`
      + ` ${salesOrganization}/${distributionChannel} (${describeSalesAreaRows(rows)});`
      + ' the division is needed to choose one'
    ),
    { noteReason: 'multipleSalesAreaRows' }
  );
}

// Target ('sap' | 'hubspot') of the recorded call that threw `error`, or null when the error did
// not come from a recorded call. Same matching rule as the total-outage check.
function findFailedCallTarget(callRecorder, error) {
  const failed = (callRecorder.calls ?? []).find((call) => call?.ok === false
    && (call.error === error || call.error?.message === error?.message));

  return failed?.target ?? null;
}

export class SyncS4LineItemPricesByPriceList {
  constructor({
    credentialRepository,
    createPriceListClient,
    hubspotPriceClient,
    buildErrorResponseSnapshot,
    buildWebhookSyncErrorEntry,
    buildLineItemPriceAudit = () => null,
    createSapCallRecorder = () => ({ record: (_options, run) => run(), calls: [], droppedCalls: 0 }),
    notifyLineItemPriceOutcome,
    dateProvider,
    // Opcionales: sin resolver no se consulta stock y el comportamiento es el de siempre.
    // `lineItemStockResolver` expone `resolveStockProperties({ sapConfig, tenantModels,
    // itemCodes })` -> Map<itemCode, { propiedad: número }>. `listWritableLineItemPropertyNames`
    // es `({ token }) => Promise<Set<string>>`; sin ella no se filtran las propiedades.
    lineItemStockResolver = null,
    listWritableLineItemPropertyNames = null,
    // Opcionales, "stock de la bodega seleccionada": `selectedWarehouseConfigRepository` expone
    // `getConfig({ tenantModels })` -> config normalizada o null (feature apagada);
    // `selectedWarehouseStockResolver` expone `resolveStock({ sapConfig, plants, storageLocations,
    // itemCodes })` -> Map<clave, cantidad>. Sin alguno de los dos no se hace nada.
    selectedWarehouseConfigRepository = null,
    selectedWarehouseStockResolver = null,
    // Optional: `selectedWarehouseBatchResolver.resolveBatchRows({ sapConfig, plants,
    // storageLocations, itemCodes })` -> { stockRows, batchRows }. Only used when the stock config
    // has an active `batchExpiry` block.
    selectedWarehouseBatchResolver = null,
    // Optional, only used with `stockNotices` on: `readLast({ tenantModels, dealId })` -> the notice
    // the previous event of the deal recorded, or null. Without it the notice is written every time.
    stockNoticeHistory = null,
    // Optional, only used with `s4PriceList.currencyConversion` on: `({ sapConfig }) => reader` with
    // `readExchangeRate({ sourceCurrency, targetCurrency })` -> the latest SAP rate row or null.
    // Without it a price in another currency is skipped, as when the option is off.
    createExchangeRateReader = null,
    logger = { warn: () => {} },
  }) {
    // Sin default: la fecha decide qué condiciones de SAP están vigentes, y un default silencioso
    // acá no se distingue del cableado real desde ningún test (el patrón del parámetro que quedó
    // sin cablear con la suite en verde ya pasó tres veces en este repo). Se exige explícita para
    // que la composición no pueda dejar de pasarla sin que algo falle.
    if (typeof dateProvider !== 'function') {
      throw new Error('dateProvider is required for SyncS4LineItemPricesByPriceList');
    }

    // Exigida por el mismo motivo que dateProvider: un default no-op acá significa "las notas
    // nunca se escriben" y ningún test lo distingue de la composición cableada, que es
    // exactamente el bug que ya se colgó tres veces en este repo.
    if (typeof notifyLineItemPriceOutcome !== 'function') {
      throw new Error('notifyLineItemPriceOutcome is required for SyncS4LineItemPricesByPriceList');
    }

    this.credentialRepository = credentialRepository;
    this.createPriceListClient = createPriceListClient;
    this.hubspotPriceClient = hubspotPriceClient;
    this.buildErrorResponseSnapshot = buildErrorResponseSnapshot;
    this.buildWebhookSyncErrorEntry = buildWebhookSyncErrorEntry;
    this.buildLineItemPriceAudit = buildLineItemPriceAudit;
    this.createSapCallRecorder = createSapCallRecorder;
    this.notifyLineItemPriceOutcome = notifyLineItemPriceOutcome;
    this.dateProvider = dateProvider;
    this.lineItemStockResolver = lineItemStockResolver;
    this.listWritableLineItemPropertyNames = listWritableLineItemPropertyNames;
    this.selectedWarehouseConfigRepository = selectedWarehouseConfigRepository;
    this.selectedWarehouseStockResolver = selectedWarehouseStockResolver;
    this.selectedWarehouseBatchResolver = selectedWarehouseBatchResolver;
    this.stockNoticeHistory = stockNoticeHistory;
    this.createExchangeRateReader = createExchangeRateReader;
    this.logger = logger;
  }

  // Latest SAP rate of `currency` against the pivot currency (units of `currency` per 1 USD), read
  // once per event. NUNCA lanza: a failed read, an empty answer or an unusable rate is a null, and
  // the caller then behaves as if the option did not exist (no price, existing note).
  async readPivotRate({ fx, currency, callRecorder, sapConfig, tenantKey, dealId }) {
    if (fx.rates.has(currency)) {
      return fx.rates.get(currency);
    }

    let parsed = null;

    try {
      if (typeof this.createExchangeRateReader !== 'function') {
        throw new Error('the exchange rate reader is not configured');
      }

      fx.reader ??= this.createExchangeRateReader({ sapConfig });

      const row = await callRecorder.record(
        {
          target: 'sap',
          method: 'GET',
          path: '/FAC_CURRENCY_EXCHANGE_RATE_SRV/C_CrcyExchangeRateTrend',
          params: { sourceCurrency: currency, targetCurrency: RATE_PIVOT_CURRENCY, exchangeRateType: 'M' },
        },
        () => fx.reader.readExchangeRate({ sourceCurrency: currency, targetCurrency: RATE_PIVOT_CURRENCY })
      );

      parsed = parseExchangeRate(row);
    } catch (error) {
      this.logger.warn?.({
        msg: 'S4 line item prices: the exchange rate could not be read; the price is not converted',
        tenantKey,
        dealId,
        currency,
        error: error.message,
      });
    }

    fx.rates.set(currency, parsed);

    return parsed;
  }

  // `s4PriceList.currencyConversion`: the SAP price in `fromCurrency` converted to the deal
  // currency, or null (no rate, unusable rate, rate older than `maxRateAgeDays`, SAP read failed).
  async convertToDealCurrency({
    fx, amount, fromCurrency, toCurrency, callRecorder, sapConfig, tenantKey, dealId,
  }) {
    const rates = {};

    for (const currency of listRequiredRateCurrencies(fromCurrency, toCurrency)) {
      // eslint-disable-next-line no-await-in-loop
      rates[currency] = await this.readPivotRate({
        fx, currency, callRecorder, sapConfig, tenantKey, dealId,
      });
    }

    const converted = convertPriceViaPivot({
      amount,
      fromCurrency,
      toCurrency,
      rates,
      now: this.dateProvider(),
      maxAgeDays: fx.maxRateAgeDays,
    });

    if (!converted) {
      this.logger.warn?.({
        msg: 'S4 line item prices: no usable exchange rate; the price is not converted',
        tenantKey,
        dealId,
        fromCurrency,
        toCurrency,
        maxRateAgeDays: fx.maxRateAgeDays,
      });
    }

    return converted;
  }

  // `s4PriceList.quantityScales`: the tiers of a condition record, read at most once per record and
  // event (`scales.cache`), whatever the number of lines. NUNCA lanza: a failed read is cached as
  // such and the caller keeps the record's own price.
  async readQuantityScale({
    scales, priceListClient, conditionRecord, callRecorder, tenantKey, dealId,
  }) {
    if (scales.cache.has(conditionRecord)) {
      return scales.cache.get(conditionRecord);
    }

    let outcome;

    try {
      if (typeof priceListClient?.fetchScale !== 'function') {
        throw new Error('the price list client cannot read quantity scales');
      }

      const scale = await callRecorder.record(
        {
          target: 'sap',
          method: 'GET',
          path: '/API_SLSPRICINGCONDITIONRECORD_SRV/A_SlsPrcgCndnRecordScale',
          params: { conditionRecord },
        },
        () => priceListClient.fetchScale({ conditionRecord })
      );

      outcome = scale ? { scale } : { reason: SCALE_REASONS.RECORD_NOT_FOUND };
    } catch (error) {
      this.logger.warn?.({
        msg: 'S4 line item prices: the quantity scale could not be read; the record price is kept',
        tenantKey,
        dealId,
        conditionRecord,
        reason: SCALE_REASONS.READ_FAILED,
        error: error.message,
      });
      outcome = { reason: SCALE_REASONS.READ_FAILED, logged: true };
    }

    scales.cache.set(conditionRecord, outcome);

    return outcome;
  }

  // `s4PriceList.quantityScales`: swaps the price of the record that was ALREADY selected for the
  // tier of the line quantity. Any fallback returns the same `resolved` and a reason code (logged);
  // the tier is applied BEFORE the currency conversion. Returns { resolved, quantityScale }.
  async applyQuantityScaleToLine({
    scales, resolved, candidates, quantity, priceListClient, callRecorder, tenantKey, dealId, lineItemId, itemCode,
  }) {
    const conditionRecord = resolved?.conditionRecord;

    if (!conditionRecord) {
      return { resolved, quantityScale: null };
    }

    const outcome = await this.readQuantityScale({
      scales, priceListClient, conditionRecord, callRecorder, tenantKey, dealId,
    });
    const candidate = (Array.isArray(candidates) ? candidates : [])
      .find((entry) => entry?.conditionRecord === conditionRecord);
    const applied = outcome.scale
      ? applyQuantityScale({ resolved, candidate, scale: outcome.scale, quantity })
      : { resolved, reason: outcome.reason, tier: null };
    const context = {
      tenantKey, dealId, lineItemId, itemCode, conditionRecord, quantity, reason: applied.reason,
    };

    if (applied.reason === SCALE_REASONS.APPLIED) {
      this.logger.info?.({
        msg: 'S4 line item prices: priced by quantity scale tier', ...context, ...applied.tier,
      });
    } else if (applied.reason === SCALE_REASONS.NO_SCALE) {
      this.logger.debug?.({ msg: 'S4 line item prices: the record has no quantity scale', ...context });
    } else if (applied.reason === SCALE_REASONS.BELOW_FIRST_TIER) {
      this.logger.info?.({
        msg: 'S4 line item prices: quantity is below the first scale tier; the record price is kept',
        ...context,
      });
    } else if (!outcome.logged) {
      this.logger.warn?.({
        msg: 'S4 line item prices: the quantity scale is not usable; the record price is kept',
        ...context,
      });
    }

    return {
      resolved: applied.resolved,
      quantityScale: { applied: applied.reason === SCALE_REASONS.APPLIED, reason: applied.reason, ...applied.tier },
    };
  }

  // Stock de la bodega (ubicación de almacén) que el asesor eligió en cada línea, en UNA propiedad
  // configurable. NUNCA lanza: es un complemento del precio y cualquier fallo (config, S/4,
  // HubSpot) se registra y se audita sin tocar el resultado. Sin config activa no hace nada ni
  // llama a S/4; una línea sin bodega elegida se omite en silencio. El stock en 0 se escribe.
  // Devuelve el bloque de audit, o null si no había nada que hacer.
  async attachSelectedWarehouseStock({
    enrichedLineItems, lineItems, salesOrganization, callRecorder, sapConfig, tenantModels,
    token, tenantKey, dealId, stockOnlyLineItems = [],
  }) {
    if (!this.selectedWarehouseConfigRepository || !this.selectedWarehouseStockResolver) {
      return null;
    }

    try {
      const config = await this.selectedWarehouseConfigRepository.getConfig({ tenantModels });

      if (!config) {
        return null;
      }

      // Auto stock mode replaces the warehouse selection flow for the whole deal.
      if (config.autoStock) {
        return await this.attachAutoStock({
          config,
          enrichedLineItems,
          stockOnlyLineItems,
          salesOrganization,
          callRecorder,
          sapConfig,
          token,
          tenantKey,
          dealId,
        });
      }

      const sourceById = new Map(lineItems.map((lineItem) => [toNonEmptyString(lineItem?.id), lineItem]));
      const rawSelections = enrichedLineItems
        .map((lineItem) => {
          const source = sourceById.get(lineItem.id);
          const value = toNonEmptyString(
            source?.properties?.[config.selectedWarehouseProperty]
              ?? source?.[config.selectedWarehouseProperty]
          );

          return value ? { lineItem, value } : null;
        })
        .filter(Boolean);

      if (rawSelections.length === 0) {
        return null;
      }

      const plants = resolvePlantsForSalesOrganization(config, salesOrganization);

      if (plants.length === 0) {
        this.logger.warn?.({
          msg: 'S4 line item prices: selected warehouse stock skipped, no plant for the sales organization',
          tenantKey,
          dealId,
          salesOrganization,
        });

        return { warnings: [{ code: 'plantNotResolved', message: 'No plant for the sales organization' }] };
      }

      // HubSpot rechaza el lote ENTERO si una propiedad no existe: se verifica antes de gastar la
      // llamada a S/4.
      const writable = this.listWritableLineItemPropertyNames
        ? await this.listWritableLineItemPropertyNames({ token })
        : null;

      if (writable && !writable.has(config.stockProperty)) {
        this.logger.warn?.({
          msg: 'S4 line item prices: selected warehouse stock skipped, property not writable',
          tenantKey,
          dealId,
          property: config.stockProperty,
        });

        return {
          warnings: [{
            code: 'stockPropertyNotWritable',
            property: config.stockProperty,
            message: `Stock property "${config.stockProperty}" does not exist or is read-only on line items; skipped`,
          }],
        };
      }

      // Lines that cannot be served (malformed value, plant that is not the deal's, location outside
      // the allowlist) are cleared, never read from S/4, and audited; the rest are "selections".
      const selections = [];
      const warnings = [];
      const clearedProperties = {
        [config.stockProperty]: '',
        ...(config.batchExpiry
          ? Object.fromEntries(listSelectedWarehouseBatchPropertyNames(config.batchExpiry).map((name) => [name, '']))
          : {}),
      };
      const toClear = [];

      for (const { lineItem, value } of rawSelections) {
        const parsed = parseSelectedWarehouseValue(value);

        if (!parsed) {
          warnings.push({
            code: 'warehouseValueInvalid',
            lineItemId: lineItem.id,
            value,
            message: `Selected warehouse value "${value}" is not PLANT-LOCATION or a storage location; skipped`,
          });
          continue;
        }

        const linePlants = parsed.plant ? [parsed.plant] : plants;
        const detail = {
          lineItemId: lineItem.id, value, plant: parsed.plant ?? plants.join(','), location: parsed.location,
        };

        if (parsed.plant && !plants.includes(parsed.plant)) {
          warnings.push({
            code: 'warehousePlantMismatch',
            ...detail,
            message: `Plant ${parsed.plant} of the selected warehouse is not the deal plant (${plants.join(',')})`,
          });
          toClear.push(lineItem);
        } else if (!isWarehouseAllowedForPlants(config, linePlants, parsed.location)) {
          warnings.push({
            code: 'warehouseNotAllowed',
            ...detail,
            message: `Storage location ${parsed.location} is not allowed for plant ${detail.plant}`,
          });
          toClear.push(lineItem);
        } else {
          selections.push({
            lineItem, storageLocation: parsed.location, plants: linePlants,
          });
        }
      }

      if (warnings.length > 0) {
        this.logger.warn?.({
          msg: 'S4 line item prices: selected warehouse lines not served',
          tenantKey,
          dealId,
          warnings: warnings.map(({ code, lineItemId, value }) => ({ code, lineItemId, value })),
        });
      }

      for (const lineItem of toClear) {
        const names = Object.keys(clearedProperties).filter((name) => !writable || writable.has(name));

        lineItem.warehouseStockProperties = {
          ...(lineItem.warehouseStockProperties ?? {}),
          ...Object.fromEntries(names.map((name) => [name, clearedProperties[name]])),
        };
      }

      if (selections.length === 0) {
        return { warnings, plants, lineCount: 0 };
      }

      const readPlants = [...new Set(selections.flatMap((entry) => entry.plants))];
      const storageLocations = [...new Set(selections.map((entry) => entry.storageLocation))];
      const itemCodes = [...new Set(selections.map((entry) => entry.lineItem.itemCode))];
      // Plain object en lugar de Map: el grabador serializa la respuesta al audit.
      const stock = new Map(Object.entries(await callRecorder.record(
        {
          target: 'sap',
          method: 'GET',
          path: '/API_MATERIAL_STOCK_SRV/A_MatlStkInAcctMod',
          params: { plants: readPlants.join(','), storageLocations: storageLocations.join(','), materials: itemCodes.join(',') },
        },
        async () => Object.fromEntries(await this.selectedWarehouseStockResolver.resolveStock({
          sapConfig, plants: readPlants, storageLocations, itemCodes,
        }))
      )));

      for (const { lineItem, storageLocation, plants: linePlants } of selections) {
        const total = linePlants.reduce((sum, plant) => sum + (stock.get(buildSelectedWarehouseStockKey({
          material: lineItem.itemCode, plant, storageLocation,
        })) ?? 0), 0);

        lineItem.warehouseStockProperties = {
          ...(lineItem.warehouseStockProperties ?? {}),
          [config.stockProperty]: Math.round(total * 1000) / 1000,
        };
      }

      const audit = { warnings, plants: readPlants, lineCount: selections.length };

      if (config.batchExpiry && this.selectedWarehouseBatchResolver) {
        audit.batchExpiry = await this.attachSelectedWarehouseBatchExpiry({
          batchConfig: config.batchExpiry,
          selections,
          plants: readPlants,
          writable,
          callRecorder,
          sapConfig,
          tenantKey,
          dealId,
        });
      }

      return audit;
    } catch (error) {
      this.logger.warn?.({
        msg: 'S4 line item prices: selected warehouse stock could not be resolved; writing prices only',
        tenantKey,
        dealId,
        error: error.message,
      });

      return { warnings: [], error: { message: error.message } };
    }
  }

  // Auto stock mode (`autoStock` block of the config): every line item gets the free-use stock of
  // the deal's plant (= the sales organization, `plantBySalesOrganization` does not apply) over the
  // allowed warehouses as ONE total number, plus a per-(warehouse, batch) detail text. Properties
  // are assigned only after S/4 answered and every line was computed: when S/4 fails (the caller
  // catches it) the existing HubSpot values are left untouched. Lines the price sync skipped
  // (`stockOnlyLineItems`: no price condition, or a currency that differs from the deal) get the same
  // two properties; they are written by `writeStockOnlyLineItems`. Returns the audit block.
  async attachAutoStock({
    config, enrichedLineItems, stockOnlyLineItems = [], salesOrganization, callRecorder, sapConfig,
    token, tenantKey, dealId,
  }) {
    const { autoStock } = config;
    const plant = toNonEmptyString(salesOrganization)?.toUpperCase();
    const stockLineItems = [...enrichedLineItems, ...stockOnlyLineItems];

    if (!this.selectedWarehouseBatchResolver || stockLineItems.length === 0) {
      return null;
    }

    if (!plant) {
      this.logger.warn?.({
        msg: 'S4 line item prices: auto stock skipped, no plant for the sales organization',
        tenantKey,
        dealId,
        salesOrganization,
      });

      return { warnings: [{ code: 'plantNotResolved', message: 'No plant for the sales organization' }] };
    }

    const writable = this.listWritableLineItemPropertyNames
      ? await this.listWritableLineItemPropertyNames({ token })
      : null;
    const names = listAutoStockPropertyNames(autoStock);
    const skipped = writable ? names.filter((name) => !writable.has(name)) : [];
    const warnings = skipped.map((property) => ({
      code: 'stockPropertyNotWritable',
      property,
      message: `Stock property "${property}" does not exist or is read-only on line items; skipped`,
    }));

    if (skipped.length > 0) {
      this.logger.warn?.({
        msg: 'S4 line item prices: auto stock properties skipped, not writable on line items',
        tenantKey,
        dealId,
        properties: skipped,
      });
    }

    if (skipped.length === names.length) {
      return { warnings };
    }

    const allowedWarehouses = config.allowedWarehousesByPlant?.[plant] ?? null;
    const itemCodes = [...new Set(stockLineItems.map((lineItem) => lineItem.itemCode))];
    const notices = config.stockNotices ?? null;
    let rows = null;

    try {
      // The recorded response is a summary: the raw rows do not belong in the audit.
      await callRecorder.record(
        {
          target: 'sap',
          method: 'GET',
          path: '/API_MATERIAL_STOCK_SRV/A_MatlStkInAcctMod',
          params: { plants: plant, storageLocations: (allowedWarehouses ?? []).join(','), materials: itemCodes.join(',') },
        },
        async () => {
          rows = await this.selectedWarehouseBatchResolver.resolveBatchRows({
            sapConfig,
            plants: [plant],
            storageLocations: allowedWarehouses ?? [],
            itemCodes,
            allLocations: true,
          });

          return { stockRows: rows.stockRows.length, batchRows: rows.batchRows.length };
        }
      );
    } catch (error) {
      // INV-10 (opt-in): SAP did not answer. Nothing was computed and nothing is assigned, so the
      // stock already on the lines is neither cleared nor replaced by 0, and the price is written as
      // always. Only this SAP read is classified: a HubSpot or config error never gets here.
      if (notices?.unavailable && isSapUnavailableError(error)) {
        this.logger.warn?.({
          msg: 'S4 line item prices: auto stock not read, SAP did not answer; keeping the existing stock',
          tenantKey,
          dealId,
          error: error.message,
        });

        return {
          warnings,
          error: { message: error.message },
          stockNotice: { kind: STOCK_NOTICE_KINDS.unavailable, plant, products: itemCodes },
        };
      }

      throw error;
    }

    const lookup = createAutoStockLookup({
      stockRows: rows.stockRows,
      batchRows: rows.batchRows,
      plant,
      allowedWarehouses,
      batchFilter: autoStock.batchFilterByPlant[plant] ?? null,
      includeExpired: autoStock.includeExpired,
      now: this.dateProvider(),
    });
    const computed = stockLineItems.map((lineItem) => {
      const { total, detail } = lookup(lineItem.itemCode);
      const properties = {
        [autoStock.totalProperty]: total,
        [autoStock.batchDetailProperty]: detail,
      };

      return {
        lineItem,
        properties: Object.fromEntries(Object.entries(properties).filter(([name]) => !skipped.includes(name))),
      };
    });

    for (const { lineItem, properties } of computed) {
      lineItem.warehouseStockProperties = { ...(lineItem.warehouseStockProperties ?? {}), ...properties };
    }

    // INV-09 (opt-in): SAP answered and some products have no available stock (total 0). One entry
    // per product, however many lines carry it. With any notice on, the record is ALWAYS returned,
    // even with no products: a successful read must also clear an earlier "unavailable" notice, or
    // the next outage with the same products would look like a repeat of that old one.
    const stockNotice = notices
      ? {
        kind: notices.noStock ? STOCK_NOTICE_KINDS.noStock : null,
        plant,
        products: notices.noStock ? itemCodes.filter((itemCode) => lookup(itemCode).total === 0) : [],
      }
      : null;

    return {
      warnings,
      plants: [plant],
      lineCount: enrichedLineItems.length,
      autoStock: true,
      ...(stockOnlyLineItems.length > 0 ? { stockOnlyLineCount: stockOnlyLineItems.length } : {}),
      ...(stockNotice ? { stockNotice } : {}),
    };
  }

  // Stock notice for the seller (INV-09 / INV-10, both opt-in): ONE note per event, however many
  // lines are affected, written with the same notifier (and so the same `requireMessageHS` switch)
  // as the price notes. Not repeated when the previous event of the deal already wrote the same
  // notice (same kind, plant and products): that is how a seller who keeps editing the deal is not
  // buried in identical notes. NUNCA lanza: a failure here is logged and recorded in the audit
  // block, and the price and the stock are not touched. The result is recorded in
  // `selectedWarehouseStock.stockNotice` (`noteWritten`, `skipped: 'unchanged'`).
  async writeStockNotice({
    selectedWarehouseStock, tenantModels, tenantKey, token, dealId,
  }) {
    const notice = selectedWarehouseStock?.stockNotice;

    if (!notice) {
      return;
    }

    try {
      const body = buildStockNoticeBody(notice);

      if (!body) {
        // Nothing to tell this time. The empty record is kept on purpose: it is what makes the same
        // notice be written again if it comes back later.
        Object.assign(notice, { kind: null, products: [], signature: '', noteWritten: false });
        return;
      }

      notice.signature = buildStockNoticeSignature(notice);

      let previous = null;

      try {
        previous = await this.stockNoticeHistory?.readLast({ tenantModels, dealId }) ?? null;
      } catch (error) {
        // Fail open: a repeated note is better than a lost one.
        this.logger.warn?.({
          msg: 'S4 line item prices: could not read the previous stock notice; writing it again',
          tenantKey,
          dealId,
          error: error.message,
        });
      }

      if (previous?.noteWritten === true && previous.signature === notice.signature) {
        Object.assign(notice, { noteWritten: true, skipped: 'unchanged' });
        return;
      }

      notice.noteWritten = await this.notifyLineItemPriceOutcome({
        tenantModels, tenantKey, token, dealId, body,
      }) === true;
    } catch (error) {
      notice.noteWritten = false;
      this.logger.warn?.({
        msg: 'S4 line item prices: the stock notice could not be written',
        tenantKey,
        dealId,
        error: error.message,
      });
    }
  }

  // Total SAP outage (INV-10 completed): the price read fails first and the stock is never reached,
  // so the only note of the event is the price failure note. With `stockNotices.unavailable` on and
  // ONLY when the cause is "SAP did not answer" (timeout, connection, 5xx; never a 4xx or a code
  // error, and never a HubSpot failure: the failed call must be a recorded SAP call), that same note
  // gets one more paragraph. No second note.
  //
  // Returns null (note untouched, exactly as before) or `{ line, notice, skip }`. `skip` is true when
  // the previous event of the deal already wrote this same outage note: HubSpot redelivers a failed
  // event, and without this every retry would stack another identical note. NUNCA lanza.
  async resolvePriceOutageStockNotice({
    error, callRecorder, tenantModels, tenantKey, dealId, plant,
  }) {
    try {
      if (!this.selectedWarehouseConfigRepository || !plant || !isSapUnavailableError(error)) {
        return null;
      }

      const failedSapCall = callRecorder.calls.some((call) => call?.ok === false
        && call.target === 'sap'
        && (call.error === error || call.error?.message === error?.message));

      if (!failedSapCall) {
        return null;
      }

      const config = await this.selectedWarehouseConfigRepository.getConfig({ tenantModels });

      if (!config?.stockNotices?.unavailable) {
        return null;
      }

      const notice = {
        kind: 'unavailable', plant, products: [], source: 'priceFailure',
        signature: buildPriceOutageSignature(plant), noteWritten: false,
      };
      let previous = null;

      try {
        previous = await this.stockNoticeHistory?.readLast({ tenantModels, dealId }) ?? null;
      } catch (historyError) {
        // Fail open: a repeated note is better than a lost one.
        this.logger.warn?.({
          msg: 'S4 line item prices: could not read the previous stock notice; writing it again',
          tenantKey,
          dealId,
          error: historyError.message,
        });
      }

      const skip = previous?.noteWritten === true && previous.signature === notice.signature;

      if (skip) {
        Object.assign(notice, { noteWritten: true, skipped: 'unchanged' });
      }

      return { line: buildPriceOutageStockLine(), notice, skip };
    } catch (resolveError) {
      this.logger.warn?.({
        msg: 'S4 line item prices: could not evaluate the stock notice of a total SAP outage',
        tenantKey,
        dealId,
        error: resolveError.message,
      });
      return null;
    }
  }

  // Hands the price note to the notifier. With `s4PriceList.sellerNotes` off (default) this is
  // exactly what it always was: the original builder, written every time. With it on, the seller
  // version of the note is built, it is not written again when the previous price note of the deal
  // says the same, and the outcome comes back as `record` for the event audit
  // (`rounds[0].priceNote`). An empty record (nothing to tell) is kept on purpose: it is what makes a
  // problem that was solved and came back be written again. NUNCA lanza in the seller path: a
  // history that cannot be read means the note is written (a repeated note beats a lost one).
  // -> { noteWritten, record }
  async deliverPriceNote({
    sellerNotes, noteInput, failureCategory = null, tenantModels, tenantKey, token, dealId,
  }) {
    if (!sellerNotes) {
      const noteWritten = await this.notifyLineItemPriceOutcome({
        tenantModels, tenantKey, token, dealId, body: buildLineItemPriceNoteBody(noteInput),
      });

      return { noteWritten, record: null };
    }

    try {
      const note = buildSellerPriceNote({ ...noteInput, failureCategory });

      if (!note) {
        return { noteWritten: false, record: { kind: null, signature: '', noteWritten: false } };
      }

      const record = {
        kind: note.kind,
        signature: note.signature,
        noteWritten: false,
        ...(failureCategory && noteInput.fatalErrorMessage ? { category: failureCategory } : {}),
      };
      let previous = null;

      try {
        previous = await this.stockNoticeHistory?.readLastPriceNote?.({ tenantModels, dealId }) ?? null;
      } catch (historyError) {
        this.logger.warn?.({
          msg: 'S4 line item prices: could not read the previous price note; writing it again',
          tenantKey,
          dealId,
          error: historyError.message,
        });
      }

      if (previous?.noteWritten === true && previous.signature === note.signature) {
        Object.assign(record, { noteWritten: true, skipped: 'unchanged' });

        return { noteWritten: true, record };
      }

      record.noteWritten = await this.notifyLineItemPriceOutcome({
        tenantModels, tenantKey, token, dealId, body: note.body,
      }) === true;

      return { noteWritten: record.noteWritten, record };
    } catch (error) {
      this.logger.warn?.({
        msg: 'S4 line item prices: the price note could not be written',
        tenantKey,
        dealId,
        error: error.message,
      });

      return { noteWritten: false, record: null };
    }
  }

  // Auto stock on the lines the price sync skipped: ONLY the stock properties are written. The
  // keep flags make the HubSpot client leave price, quantity and discount alone, so nothing but
  // `warehouseStockProperties` reaches the line, and the price note and the deal amount are not
  // touched. NUNCA lanza: a failure is logged and recorded in the audit block, the price result and
  // the existing HubSpot values stay as they were.
  async writeStockOnlyLineItems({
    stockOnlyLineItems, selectedWarehouseStock, callRecorder, token, tenantKey, dealId,
  }) {
    const writable = stockOnlyLineItems.filter(
      (lineItem) => Object.keys(lineItem.warehouseStockProperties ?? {}).length > 0
    );

    if (!selectedWarehouseStock || writable.length === 0) {
      return;
    }

    try {
      await callRecorder.record(
        { target: 'hubspot', method: 'POST', path: '/crm/v3/objects/line_items/batch/update' },
        () => this.hubspotPriceClient.updateLineItems({
          token,
          enrichedLineItems: writable.map((lineItem) => ({
            id: lineItem.id,
            keepPrice: true,
            keepQuantity: true,
            omitDiscount: true,
            warehouseStockProperties: lineItem.warehouseStockProperties,
          })),
          tenantKey,
        })
      );
      selectedWarehouseStock.stockOnly = { lineCount: writable.length };
    } catch (error) {
      this.logger.warn?.({
        msg: 'S4 line item prices: auto stock could not be written on the lines without a price',
        tenantKey,
        dealId,
        error: error.message,
      });
      selectedWarehouseStock.stockOnly = { lineCount: writable.length, error: { message: error.message } };
    }
  }

  // Batch expiry of the selected warehouse, written next to the stock value. NUNCA lanza: any error
  // is logged and returned as an audit block, and the line is left without batch information (the
  // stock, the price and the deal amount are not affected). Properties are only assigned once every
  // line was computed, so a failure never leaves half of the lines updated. One batch read per run
  // for all the lines. Returns the audit block.
  async attachSelectedWarehouseBatchExpiry({
    batchConfig, selections, plants, writable, callRecorder, sapConfig, tenantKey, dealId,
  }) {
    try {
      const names = listSelectedWarehouseBatchPropertyNames(batchConfig);
      const skipped = writable ? names.filter((name) => !writable.has(name)) : [];
      const warnings = skipped.map((property) => ({
        code: 'batchPropertyNotWritable',
        property,
        message: `Batch property "${property}" does not exist or is read-only on line items; skipped`,
      }));

      if (warnings.length > 0) {
        this.logger.warn?.({
          msg: 'S4 line item prices: batch expiry properties skipped, not writable on line items',
          tenantKey,
          dealId,
          properties: skipped,
        });
      }

      if (skipped.length === names.length) {
        return { warnings };
      }

      const storageLocations = [...new Set(selections.map((entry) => entry.storageLocation))];
      const itemCodes = [...new Set(selections.map((entry) => entry.lineItem.itemCode))];
      let rows = null;

      // The recorded response is a summary: the raw rows (the whole batch master of the materials)
      // do not belong in the audit.
      await callRecorder.record(
        {
          target: 'sap',
          method: 'GET',
          path: '/API_BATCH_SRV/Batch',
          params: { plants: plants.join(','), storageLocations: storageLocations.join(','), materials: itemCodes.join(',') },
        },
        async () => {
          rows = await this.selectedWarehouseBatchResolver.resolveBatchRows({
            sapConfig, plants, storageLocations, itemCodes,
          });

          return { stockRows: rows.stockRows.length, batchRows: rows.batchRows.length };
        }
      );

      const now = this.dateProvider();
      // A line may be scoped to a single plant (PLANT-LOCATION value): one lookup per plant set.
      const lookups = new Map();
      const lookupFor = (linePlants = plants) => {
        const lookupKey = linePlants.join(',');

        if (!lookups.has(lookupKey)) {
          lookups.set(lookupKey, createSelectedWarehouseBatchLookup({
            stockRows: rows.stockRows, batchRows: rows.batchRows, plants: linePlants, config: batchConfig, now,
          }));
        }

        return lookups.get(lookupKey);
      };
      const computed = selections.map(({ lineItem, storageLocation, plants: linePlants }) => ({
        lineItem,
        properties: Object.fromEntries(Object.entries(projectSelectedWarehouseBatchProperties({
          batches: lookupFor(linePlants)(lineItem.itemCode, storageLocation),
          config: batchConfig,
        })).filter(([name]) => !skipped.includes(name))),
      }));

      for (const { lineItem, properties } of computed) {
        lineItem.warehouseStockProperties = { ...(lineItem.warehouseStockProperties ?? {}), ...properties };
      }

      return { warnings, lineCount: selections.length };
    } catch (error) {
      this.logger.warn?.({
        msg: 'S4 line item prices: selected warehouse batch expiry could not be resolved; writing without it',
        tenantKey,
        dealId,
        error: error.message,
      });

      return { warnings: [], error: { message: error.message } };
    }
  }

  // Adjunta `warehouseStockProperties` a las líneas ya valorizadas. NUNCA lanza: el stock es un
  // complemento del precio, y cualquier fallo se registra, se audita y se descarta para que el
  // precio se escriba igual. HubSpot rechaza el lote ENTERO si una propiedad no existe, así que
  // las propiedades se filtran contra las escribibles del portal (sin cambiarles el nombre: la
  // integración no altera datos del cliente) y las omitidas quedan como aviso en el audit.
  // Devuelve el bloque de audit, o null si no había nada que hacer.
  async attachWarehouseStock({
    enrichedLineItems, callRecorder, sapConfig, tenantModels, token, tenantKey, dealId,
  }) {
    if (!this.lineItemStockResolver || enrichedLineItems.length === 0) {
      return null;
    }

    const itemCodes = [...new Set(enrichedLineItems.map((lineItem) => lineItem.itemCode))];

    try {
      // Plain object en lugar de Map: el grabador serializa la respuesta al audit.
      const stockByItemCode = new Map(Object.entries(await callRecorder.record(
        {
          target: 'sap',
          method: 'GET',
          path: '/API_MATERIAL_STOCK_SRV/A_MatlStkInAcctMod',
          params: { materials: itemCodes.join(',') },
        },
        async () => Object.fromEntries(
          await this.lineItemStockResolver.resolveStockProperties({
            sapConfig,
            tenantModels,
            itemCodes,
          })
        )
      )));

      if (![...stockByItemCode.values()].some((props) => Object.keys(props ?? {}).length > 0)) {
        return null;
      }

      const writable = this.listWritableLineItemPropertyNames
        ? await this.listWritableLineItemPropertyNames({ token })
        : null;
      const skipped = new Set();

      for (const lineItem of enrichedLineItems) {
        const properties = Object.entries(stockByItemCode.get(lineItem.itemCode) ?? {})
          .filter(([name]) => {
            if (!writable || writable.has(name)) {
              return true;
            }
            skipped.add(name);
            return false;
          });

        if (properties.length > 0) {
          lineItem.warehouseStockProperties = Object.fromEntries(properties);
        }
      }

      const warnings = [...skipped].map((property) => ({
        code: 'stockPropertyNotWritable',
        property,
        message: `Stock property "${property}" does not exist or is read-only on line items; skipped`,
      }));

      if (warnings.length > 0) {
        this.logger.warn?.({
          msg: 'S4 line item prices: stock properties skipped, not writable on line items',
          tenantKey,
          dealId,
          properties: [...skipped],
        });
      }

      return { warnings };
    } catch (error) {
      this.logger.warn?.({
        msg: 'S4 line item prices: warehouse stock could not be resolved; writing prices only',
        tenantKey,
        dealId,
        error: error.message,
      });

      return { warnings: [], error: { message: error.message } };
    }
  }

  // Lines whose price the seller typed. Opt-in: without the configured property, or when the portal
  // does not have it, no line is manual. A line that cannot be read stops the run instead of being
  // treated as automatic, because that would overwrite a price nobody could check.
  async readManualPrices({ property, lineItems, token, tenantKey, dealId }) {
    const byLineItemId = new Map();

    if (!property) {
      return { property: null, byLineItemId };
    }

    const writable = this.listWritableLineItemPropertyNames
      ? await this.listWritableLineItemPropertyNames({ token })
      : null;

    if (writable && !writable.has(property)) {
      this.logger.warn?.({
        msg: 'S4 line item prices: manual prices are not protected, the SAP price property is not writable',
        tenantKey,
        dealId,
        property,
      });

      return { property: null, byLineItemId };
    }

    const lineItemIds = lineItems.map((lineItem) => toNonEmptyString(lineItem?.id)).filter(Boolean);
    const { lineItems: records, failures = [] } = await this.hubspotPriceClient.readLineItems({
      token,
      lineItemIds,
      extraProperties: ['price', property],
    });

    if (failures.length > 0) {
      throw Object.assign(
        new Error(
          `Could not read the current price of ${failures.length} line items: ${failures[0]?.reason}`
        ),
        { noteReason: 'manualPriceRead' }
      );
    }

    for (const record of records) {
      const manualPrice = resolveManualPrice({
        currentPrice: record?.properties?.price,
        lastSapPrice: record?.properties?.[property],
      });

      if (manualPrice !== null) {
        byLineItemId.set(toNonEmptyString(record.id), manualPrice);
      }
    }

    return { property, byLineItemId };
  }

  async execute(payload, { tenantModels, tenant, tenantKey }) {
    const dealId = toNonEmptyString(payload?.dealId);
    const customer = toNonEmptyString(payload?.customer);
    // Negocio con company/contacto asociados pero sin idsap (cliente nuevo): se valoriza con la
    // lista por defecto del área, sin consultar el maestro de clientes de SAP. Exige la marca
    // explícita del webhook; un `customer` vacío sin ella sigue siendo un error.
    const isNewCustomer = !customer && payload?.customerWithoutIdsap === true;
    const salesOrganization = toNonEmptyString(payload?.salesOrganization)?.toUpperCase() ?? null;
    // Sin `toUpperCase`: SAP devuelve el canal como '01' y así entra al $filter y a la clave del
    // mapa de listas por defecto.
    const distributionChannel = toNonEmptyString(payload?.distributionChannel);
    let skipFinalRedelivery = false;
    // `s4PriceList.sellerNotes`: stays false (today's notes) when the config cannot be read.
    let sellerNotes = false;
    const dealCurrency = toNonEmptyString(payload?.dealCurrency)?.toUpperCase() ?? null;
    const lineItems = Array.isArray(payload?.lineItems) ? payload.lineItems : [];
    // El grabador se crea por invocación y viaja por parámetro, nunca en `this`: el caso de
    // uso es singleton en composition y guardarlo mezclaría el tráfico de un tenant con otro.
    const callRecorder = this.createSapCallRecorder();
    const auditTrail = {
      dealId,
      cardCode: customer,
      rounds: [],
      calls: callRecorder.calls,
      unresolved: Array.isArray(payload?.lineItemFailures) ? payload.lineItemFailures : [],
      amount: null,
      fatalError: null,
    };
    // Fuera del try: la nota del camino de error los necesita, y ahí ya no están en scope.
    let hubspotToken = null;
    let priceListClient = null;
    // Set once the tenant config is read; the error path needs it to zero the lines the same way.
    let preserveQuantity = false;
    let manualPrices = { property: null, byLineItemId: new Map() };
    let noteContext = {
      customer,
      newCustomer: isNewCustomer,
      salesArea: null,
      priceListType: null,
      reasonCode: null,
      customerSalesAreas: [],
    };

    try {
      if (!dealId) {
        throw new Error('dealId is required');
      }

      if (!customer && !isNewCustomer) {
        throw new Error('customer is required');
      }

      if (lineItems.length === 0) {
        throw new Error('lineItems must be a non-empty array');
      }

      // El área de ventas del negocio se valida ACÁ pero se lanza más abajo, después de tener el
      // token de HubSpot. Parece un orden arbitrario y no lo es: el asesor sólo se entera de que
      // le falta el campo por la nota en el negocio, y la nota necesita el token. Lanzar antes
      // dejaría el error únicamente en Mongo, donde no lo ve nadie fuera de soporte.
      const missingSalesArea = !salesOrganization || !distributionChannel;

      const config = await this.credentialRepository.resolveS4PriceListConfig({ tenantModels });
      preserveQuantity = config.preserveQuantity === true;
      skipFinalRedelivery = config.skipFinalRedelivery === true;
      sellerNotes = config.sellerNotes === true;

      // `s4PriceList.currencyConversion` (opt-in): null when off, so nothing below changes. It also
      // uses the seller price note (same as `sellerNotes`): the conversion note must not repeat, and
      // that is what the seller note's signature gives.
      const fx = config.currencyConversion?.enabled === true
        ? { maxRateAgeDays: config.currencyConversion.maxRateAgeDays ?? null, rates: new Map(), reader: null }
        : null;
      if (fx) {
        sellerNotes = true;
      }

      // `s4PriceList.quantityScales` (opt-in): null when off, so nothing below reads a scale.
      const scales = config.quantityScales?.enabled === true ? { cache: new Map() } : null;

      // La tarifa de SAP NO se convierte de moneda (salvo con `currencyConversion` encendida, y sólo
      // con la tasa de SAP), y toda esa decisión se apoya en que la
      // moneda quede registrada en alguna parte. `Currency` del line item enriquecido no lo lee
      // nadie al armar el payload de HubSpot: la única señal en el CRM es `currencyProperty`.
      // Sin esa clave, un negocio en DOP puede recibir un precio en USD sin ningún rastro, así
      // que se avisa en CADA corrida (no se falla: el flujo sigue siendo útil sin la propiedad).
      if (!config.currencyProperty) {
        this.logger.warn?.({
          msg: 'S4 line item prices: s4PriceList.currencyProperty is not configured;'
            + ' the SAP condition currency will not be written anywhere in HubSpot',
          tenantKey,
          dealId,
          customer,
        });
      }

      const hubspotCredentials = await this.credentialRepository.resolveHubspotCredentials({
        tenantModels,
        tenant,
      });
      const sapCredentials = await this.credentialRepository.resolveSapCredentials({
        tenantModels,
        hubspotCredentials,
      });
      const token = await this.hubspotPriceClient.getAccessToken({
        hubspotCredentials,
        tenantModels,
      });
      hubspotToken = token;

      // Recién acá se lanza: ver el comentario de `missingSalesArea`. Los precios NO se tocan —
      // sin área no se consultó nada en SAP, así que no hay nada que afirmar sobre las líneas.
      if (missingSalesArea) {
        noteContext = { ...noteContext, reasonCode: PRICE_FAILURE_REASONS.salesAreaMissing };

        throw Object.assign(
          new Error(
            'Deal has no sales organization or distribution channel'
            + ` (received salesOrganization=${JSON.stringify(payload?.salesOrganization)}`
            + ` distributionChannel=${JSON.stringify(payload?.distributionChannel)})`
          ),
          { salesAreaMissing: true, finalOutcome: true }
        );
      }

      const sapConfig = {
        ...(typeof sapCredentials?.toObject === 'function' ? sapCredentials.toObject() : sapCredentials),
        tenantKey,
      };
      priceListClient = this.createPriceListClient({ sapConfig });
      // Read before anything is written, and read here instead of in the webhook payload: a
      // redelivered event can arrive hours later, when the seller has already typed a price.
      manualPrices = await this.readManualPrices({
        property: config.sapPriceProperty, lineItems, token, tenantKey, dealId,
      });
      // Cliente nuevo: no hay fila de área de ventas que consultar. La organización y el canal los
      // declara el negocio y alcanzan para filtrar las condiciones (S4PriceListClient sólo usa
      // esos dos campos); la división no entra al filtro, así que va en null en vez de inventarla.
      let salesAreaRow = null;

      if (!isNewCustomer) {
        const salesAreaRows = await callRecorder.record(
          {
            target: 'sap',
            method: 'GET',
            path: '/API_BUSINESS_PARTNER/A_CustomerSalesArea',
            params: { customer, salesOrganization, distributionChannel },
          },
          () => priceListClient.fetchCustomerSalesAreas(customer, {
            salesOrganization,
            distributionChannel,
          })
        );
        salesAreaRow = chooseSalesAreaRow(
          Array.isArray(salesAreaRows) ? salesAreaRows : [],
          { customer, salesOrganization, distributionChannel }
        );
      }

      const salesArea = isNewCustomer
        ? { salesOrganization, distributionChannel, division: null }
        : toSalesArea(salesAreaRow);
      // Vacío es un dato, no un error: 391 clientes del sistema no tienen lista asignada.
      //
      // Se guardan SEPARADAS la lista del cliente y la efectiva: al dominio se le pasa la del
      // cliente tal cual (null si no tiene), porque si se le pasaba la de config disfrazada de
      // lista del cliente, el `source` del resultado decía `customerPriceList` para un precio
      // que en realidad salió del default. La efectiva es sólo para reportar.
      // A new customer has no row in SAP: its list is the one chosen on the HubSpot company, which
      // only travels when the tenant configured that property.
      const customerPriceListType = toNonEmptyString(
        isNewCustomer ? payload?.newCustomerPriceListType : salesAreaRow?.PriceListType
      )?.toUpperCase() ?? null;
      // El default es POR ÁREA y no global: la lista mayoritaria cambia según la combinación, y
      // un default global acierta en 5 de las 16 que existen (verificado el 2026-08-24). El mapa
      // se resuelve acá y al dominio le llega un solo código: no conoce la clave compuesta.
      const areaDefaultPriceListType = config.defaultPriceListBySalesArea?.[
        `${salesOrganization}/${distributionChannel}`
      ] ?? config.defaultPriceListType;
      const effectivePriceListType = customerPriceListType ?? areaDefaultPriceListType;
      noteContext = {
        ...noteContext,
        salesArea,
        priceListType: effectivePriceListType,
        ...(isNewCustomer && customerPriceListType
          ? { fallbackPriceListType: areaDefaultPriceListType }
          : {}),
      };
      const date = this.dateProvider();
      const candidatesByMaterial = new Map();
      const enrichedLineItems = [];
      const skippedLineItems = [];
      // Skipped for lack of a price (not for a missing id or sku): they still get the auto stock.
      const stockOnlyLineItems = [];

      for (const lineItem of lineItems) {
        const itemCode = toNonEmptyString(lineItem?.itemCode);
        const id = toNonEmptyString(lineItem?.id);

        if (!itemCode || !id) {
          skippedLineItems.push({
            id: id ?? null,
            itemCode: itemCode ?? null,
            reason: MISSING_ID_REASON,
            priceListType: effectivePriceListType,
            defaultPriceListType: areaDefaultPriceListType,
            salesArea,
          });
          continue;
        }

        // Caché por material: cliente, área y fecha son fijos en la invocación, así que dos
        // líneas del mismo producto comparten el resultado y no repiten las dos llamadas.
        if (!candidatesByMaterial.has(itemCode)) {
          // eslint-disable-next-line no-await-in-loop
          const candidates = await callRecorder.record(
            {
              target: 'sap',
              method: 'GET',
              path: '/API_SLSPRICINGCONDITIONRECORD_SRV/A_SlsPrcgCndnRecdValidity',
              params: { material: itemCode, conditionType: config.conditionType, salesArea },
            },
            () => priceListClient.fetchConditionCandidates({
              conditionType: config.conditionType,
              material: itemCode,
              salesArea,
              date,
            })
          );
          candidatesByMaterial.set(itemCode, candidates);
        }

        let resolved = resolveS4PriceForMaterial({
          candidates: candidatesByMaterial.get(itemCode),
          customer,
          customerPriceListType,
          defaultPriceListType: areaDefaultPriceListType,
          dealCurrency,
          customerPrice: config.customerPrice === true,
        });

        // Off (default): 0, negative or missing become 1, as always. On: the seller's value is kept
        // and the HubSpot client does not write the quantity (`keepQuantity`); a 0 then reaches the
        // quotation builder, which rejects it. The deal total never counts a negative quantity.
        const sellerQuantity = preserveQuantity ? readSellerQuantity(lineItem?.quantity) : null;
        const quantity = preserveQuantity ? (sellerQuantity ?? 1) : normalizeQuantity(lineItem?.quantity);
        const totalQuantity = preserveQuantity ? Math.max(quantity, 0) : quantity;

        // `quantityScales` (opt-in, null when off: no SAP read at all). The tier of the line
        // quantity replaces the price of the record already selected; the conversion below then
        // works on the tier price.
        let quantityScale = null;

        if (scales && resolved) {
          // eslint-disable-next-line no-await-in-loop
          const scaled = await this.applyQuantityScaleToLine({
            scales,
            resolved,
            candidates: candidatesByMaterial.get(itemCode),
            quantity,
            priceListClient,
            callRecorder,
            tenantKey,
            dealId,
            lineItemId: id,
            itemCode,
          });

          resolved = scaled.resolved;
          quantityScale = scaled.quantityScale;
        }

        // Con `currencyConversion` encendida, la tarifa en otra moneda se convierte a la del negocio
        // con la tasa de SAP; si no hay tasa usable la línea sigue el camino de siempre (se saltea).
        let conversion = null;

        if (fx && resolved?.currencyMismatch) {
          // eslint-disable-next-line no-await-in-loop
          const converted = await this.convertToDealCurrency({
            fx,
            amount: resolved.price,
            fromCurrency: resolved.currency,
            toCurrency: dealCurrency,
            callRecorder,
            sapConfig,
            tenantKey,
            dealId,
          });

          if (converted) {
            conversion = {
              fromCurrency: converted.fromCurrency,
              toCurrency: converted.toCurrency,
              originalPrice: roundCurrency(resolved.price),
              multiplier: converted.multiplier,
              rateDate: converted.rateDate,
            };
            resolved = {
              ...resolved, price: converted.price, currency: dealCurrency, currencyMismatch: false,
            };
          }
        }

        // El campo `price` del line item NO lleva moneda propia: hereda la del negocio. Escribir
        // ahí una tarifa en otra moneda es un precio silenciosamente equivocado, no un redondeo
        // — en DPDO/01 hay 200 condiciones en USD y 136 en DOP sobre materiales distintos, así
        // que el caso es real. Se saltea la línea y la nota lo dice.
        if (resolved?.currencyMismatch) {
          const reason = buildCurrencyMismatchReason(resolved.currency, dealCurrency);

          this.logger.warn?.({
            msg: 'Line item skipped: SAP condition currency does not match the deal currency',
            tenantKey,
            dealId,
            lineItemId: id,
            itemCode,
            conditionCurrency: resolved.currency,
            dealCurrency,
            conditionRecord: resolved.conditionRecord,
            salesArea,
          });
          skippedLineItems.push({
            id,
            itemCode,
            reason,
            priceListType: effectivePriceListType,
            defaultPriceListType: areaDefaultPriceListType,
            salesArea,
          });
          stockOnlyLineItems.push({ id, itemCode });
          continue;
        }

        if (!resolved) {
          this.logger.warn?.({
            msg: 'Line item skipped: no S4 price condition record found',
            tenantKey,
            dealId,
            lineItemId: id,
            itemCode,
            customerPriceListType,
            effectivePriceListType,
            defaultPriceListType: areaDefaultPriceListType,
            salesArea,
          });
          skippedLineItems.push({
            id,
            itemCode,
            reason: NO_PRICE_REASON,
            priceListType: effectivePriceListType,
            defaultPriceListType: areaDefaultPriceListType,
            salesArea,
          });
          stockOnlyLineItems.push({ id, itemCode });
          continue;
        }

        const sapPrice = roundCurrency(resolved.price);
        const manualPrice = manualPrices.byLineItemId.get(id) ?? null;
        const price = manualPrice ?? sapPrice;

        enrichedLineItems.push({
          id,
          itemCode,
          quantity,
          ...(preserveQuantity ? { keepQuantity: true } : {}),
          Price: price,
          ...(manualPrice === null ? {} : { keepPrice: true, sapPrice }),
          // La moneda es la de la condición en SAP. Sólo se convierte con `currencyConversion`
          // encendida (tasa de SAP, nunca una propia): entonces es la del negocio.
          Currency: resolved.currency,
          ...(conversion ? { currencyConversion: { ...conversion, convertedPrice: sapPrice } } : {}),
          ...(quantityScale ? { quantityScale } : {}),
          lineTotal: roundCurrency(totalQuantity * price),
          priceListType: resolved.priceListType,
          priceSource: resolved.source,
          conditionRecord: resolved.conditionRecord,
          // Unidad de la condición, tal como vino de SAP. NO se convierte: el precio unitario
          // supone que esta unidad es la unidad base del producto en HubSpot. Viaja hasta acá
          // (y por lo tanto al audit, vía auditTrail.rounds) para que un precio raro se pueda
          // reconstruir después; la conversión de unidades sigue fuera de alcance.
          conditionQuantityUnit: resolved.conditionQuantityUnit,
          // El flujo no gestiona descuentos: los maneja HubSpot nativamente.
          omitDiscount: true,
          additionalProperties: {
            // La lista se escribe SIEMPRE que la propiedad esté configurada, incluso cuando el
            // precio salió del default del producto: si no, la línea se quedaba con la etiqueta
            // de la corrida anterior al lado de un precio de otra procedencia.
            ...(config.priceListProperty
              ? {
                [config.priceListProperty]:
                  resolved.priceListType ?? PRODUCT_DEFAULT_PRICE_LIST_LABEL,
              }
              : {}),
            ...(config.currencyProperty && resolved.currency
              ? { [config.currencyProperty]: resolved.currency }
              : {}),
            // Distingue los tres orígenes posibles (customerPriceList / defaultPriceList /
            // productDefault), que la etiqueta de lista sola no alcanza a separar: la lista de
            // config y la del cliente pueden ser la misma.
            ...(config.priceSourceProperty
              ? { [config.priceSourceProperty]: resolved.source }
              : {}),
            // Always the SAP price, also on a manual line: the next run compares against it.
            ...(manualPrices.property ? { [manualPrices.property]: String(sapPrice) } : {}),
          },
        });
      }

      const warehouseStock = await this.attachWarehouseStock({
        enrichedLineItems,
        callRecorder,
        sapConfig,
        tenantModels,
        token,
        tenantKey,
        dealId,
      });

      const selectedWarehouseStock = await this.attachSelectedWarehouseStock({
        enrichedLineItems,
        lineItems,
        stockOnlyLineItems,
        salesOrganization,
        callRecorder,
        sapConfig,
        tenantModels,
        token,
        tenantKey,
        dealId,
      });

      // Before the price writes and independent of them: the notice is about the SAP stock read, and
      // it must be one per event even when the price phase then fails or finds no price.
      await this.writeStockNotice({
        selectedWarehouseStock, tenantModels, tenantKey, token, dealId,
      });

      auditTrail.rounds = [{
        salesArea,
        customerPriceListType,
        effectivePriceListType,
        enrichedLineItems,
        skippedLineItems,
        ...(warehouseStock ? { warehouseStock } : {}),
        ...(selectedWarehouseStock ? { selectedWarehouseStock } : {}),
      }];

      if (enrichedLineItems.length === 0) {
        await this.writeStockOnlyLineItems({
          stockOnlyLineItems, selectedWarehouseStock, callRecorder, token, tenantKey, dealId,
        });

        // SAP answered: there is no price. Asking again in a few minutes gives the same answer.
        throw Object.assign(
          new Error('No line item prices could be resolved from S4 condition records'),
          { finalOutcome: true, noteReason: 'noPricesResolved' }
        );
      }

      const hubspotUpdate = await callRecorder.record(
        { target: 'hubspot', method: 'POST', path: '/crm/v3/objects/line_items/batch/update' },
        () => this.hubspotPriceClient.updateLineItems({ token, enrichedLineItems, tenantKey })
      );
      await this.writeStockOnlyLineItems({
        stockOnlyLineItems, selectedWarehouseStock, callRecorder, token, tenantKey, dealId,
      });
      // La decisión de NO convertir monedas está tomada; el problema es agregar unidades
      // distintas. Si las líneas valorizadas traen tarifas en más de una moneda (hay materiales
      // en USD y otros en DOP), la suma no es correcta en ninguna de las dos, así que el `amount`
      // del negocio NO se toca: se deja el que tenía, se avisa con el detalle y el resultado lo
      // dice (`meta.dealUpdated: false` + motivo). Las líneas sí se escriben: cada una es
      // correcta en su propia moneda.
      const currencies = [...new Set(
        enrichedLineItems.map((lineItem) => lineItem.Currency).filter(Boolean)
      )];
      const hasMixedCurrencies = currencies.length > 1;
      const totalAmount = hasMixedCurrencies
        ? null
        : roundCurrency(enrichedLineItems.reduce((sum, lineItem) => sum + lineItem.lineTotal, 0));
      let dealNotUpdatedReason = null;

      if (hasMixedCurrencies) {
        dealNotUpdatedReason = `line item prices are in ${currencies.length} currencies`
          + ` (${currencies.join(', ')}); the deal amount would mix them and was left untouched`;

        this.logger.warn?.({
          msg: 'S4 line item prices: deal amount not updated, mixed line item currencies',
          tenantKey,
          dealId,
          customer,
          currencies,
          lineItems: enrichedLineItems.map((lineItem) => ({
            id: lineItem.id,
            itemCode: lineItem.itemCode,
            currency: lineItem.Currency,
            lineTotal: lineItem.lineTotal,
          })),
        });
      }

      const dealUpdate = hasMixedCurrencies
        ? null
        : await callRecorder.record(
          { target: 'hubspot', method: 'PATCH', path: `/crm/v3/objects/deals/${dealId}` },
          () => this.hubspotPriceClient.updateDealAmount({ token, dealId, totalAmount, tenantKey })
        );

      // Después de las escrituras: la nota cuenta lo que YA pasó. Si algo de esto falla, el
      // error se propaga y la nota la escribe el camino de error con el motivo real.
      const delivery = await this.deliverPriceNote({
        sellerNotes,
        noteInput: {
          ...noteContext,
          updatedCount: enrichedLineItems.length,
          skippedLineItems,
          // A line with a price the seller typed keeps it, so nothing was converted there.
          convertedLineItems: enrichedLineItems
            .filter((lineItem) => lineItem.currencyConversion && lineItem.keepPrice !== true)
            .map((lineItem) => ({ itemCode: lineItem.itemCode, ...lineItem.currencyConversion })),
        },
        tenantModels,
        tenantKey,
        token,
        dealId,
      });

      if (delivery.record) {
        auditTrail.rounds[0].priceNote = delivery.record;
      }

      auditTrail.amount = {
        totalAmount,
        currencies,
        skippedReason: dealNotUpdatedReason,
        response: dealUpdate?.response ?? null,
      };

      return {
        data: {
          dealId,
          customer,
          salesArea,
          priceListType: effectivePriceListType,
          totalAmount,
          currencies,
          lineItems: enrichedLineItems,
          skippedLineItems,
        },
        meta: {
          requestedCount: lineItems.length,
          updatedCount: Array.isArray(hubspotUpdate?.response?.results)
            ? hubspotUpdate.response.results.length
            : enrichedLineItems.length,
          skippedCount: skippedLineItems.length,
          dealUpdated: !hasMixedCurrencies,
          ...(dealNotUpdatedReason ? { dealNotUpdatedReason } : {}),
        },
        // buildLineItemPriceAudit es obligatorio: los `params` de OData ($filter, $select) se
        // aplanan a un string clave=valor (nunca quedan como clave de objeto), y sanitizeAuditKeys
        // renombra `$x` -> `_$x` en los cuerpos de request/response de las llamadas. Sin eso el
        // $set del WebhookEvent se cae completo contra el Mongo de producción (< 5.0).
        audit: this.buildLineItemPriceAudit({ ...auditTrail, droppedCalls: callRecorder.droppedCalls }),
      };
    } catch (error) {
      // El cliente no está registrado en el área que declara el negocio: los precios se ponen en
      // 0 y el negocio queda en 0.
      //
      // Es destructivo a propósito y la decisión es del cliente (2026-08-24): un 0 es
      // obviamente inválido y frena la cotización, mientras un precio de una corrida anterior al
      // lado de un área equivocada se cotiza sin que nadie lo note. En la práctica pisa poco: la
      // propiedad es la `price` nativa del line item y el único que la escribe es este webhook
      // (el sync de productos usa los campos de `fieldsPricesHS`, por defecto `hs_price_usd`, y
      // no toca la `price` nativa del producto, así que las líneas nacen en 0).
      if (error?.salesAreaNotFound && hubspotToken && priceListClient) {
        // Segunda consulta SIN filtro de área: es lo único que le dice al asesor qué poner. Si
        // falla, se sigue: la nota queda peor pero los ceros importan más.
        let customerSalesAreas = [];

        try {
          const allRows = await callRecorder.record(
            {
              target: 'sap',
              method: 'GET',
              path: '/API_BUSINESS_PARTNER/A_CustomerSalesArea',
              params: { customer },
            },
            () => priceListClient.fetchCustomerSalesAreas(customer)
          );

          customerSalesAreas = (Array.isArray(allRows) ? allRows : []).map((row) => ({
            salesOrganization: toNonEmptyString(row?.SalesOrganization)?.toUpperCase() ?? null,
            distributionChannel: toNonEmptyString(row?.DistributionChannel) ?? null,
            priceListType: toNonEmptyString(row?.PriceListType)?.toUpperCase() ?? null,
          }));
        } catch (listError) {
          this.logger.warn?.({
            msg: 'S4 line item prices: could not list the customer sales areas for the note',
            tenantKey,
            dealId,
            customer,
            error: listError.message,
          });
        }

        noteContext = {
          ...noteContext,
          salesArea: { salesOrganization, distributionChannel, division: null },
          reasonCode: PRICE_FAILURE_REASONS.salesAreaNotFound,
          customerSalesAreas,
        };

        // `quantity` va con su valor real: buildHubspotBatchPayload escribe precio Y cantidad en
        // la misma llamada, así que omitirla la sobreescribiría con 1.
        const zeroedLineItems = lineItems
          .filter((lineItem) => toNonEmptyString(lineItem?.id))
          .map((lineItem) => {
            const id = toNonEmptyString(lineItem.id);
            const quantity = preserveQuantity
              ? (readSellerQuantity(lineItem?.quantity) ?? 1)
              : normalizeQuantity(lineItem?.quantity);
            const totalQuantity = preserveQuantity ? Math.max(quantity, 0) : quantity;
            const manualPrice = manualPrices.byLineItemId.get(id) ?? null;

            return {
              id,
              itemCode: toNonEmptyString(lineItem?.itemCode),
              quantity,
              ...(preserveQuantity ? { keepQuantity: true } : {}),
              Price: manualPrice ?? 0,
              lineTotal: roundCurrency(totalQuantity * (manualPrice ?? 0)),
              omitDiscount: true,
              ...(manualPrice === null ? {} : { keepPrice: true }),
              ...(manualPrices.property
                ? { additionalProperties: { [manualPrices.property]: '0' } }
                : {}),
            };
          });
        noteContext.manualPriceCount = zeroedLineItems.filter((lineItem) => lineItem.keepPrice).length;

        if (zeroedLineItems.length > 0) {
          try {
            await callRecorder.record(
              { target: 'hubspot', method: 'POST', path: '/crm/v3/objects/line_items/batch/update' },
              () => this.hubspotPriceClient.updateLineItems({
                token: hubspotToken,
                enrichedLineItems: zeroedLineItems,
                tenantKey,
              })
            );
            await callRecorder.record(
              { target: 'hubspot', method: 'PATCH', path: `/crm/v3/objects/deals/${dealId}` },
              () => this.hubspotPriceClient.updateDealAmount({
                token: hubspotToken,
                dealId,
                totalAmount: roundCurrency(
                  zeroedLineItems.reduce((sum, lineItem) => sum + lineItem.lineTotal, 0)
                ),
                tenantKey,
              })
            );
          } catch (zeroError) {
            this.logger.error?.({
              msg: 'S4 line item prices: could not zero the line items of a deal whose sales area'
                + ' does not belong to the customer',
              tenantKey,
              dealId,
              customer,
              error: zeroError.message,
            });
          }
        }
      }

      auditTrail.fatalError = {
        message: error.message,
        status: error?.response?.status ?? null,
        endpoint: error?.details?.endpoint ?? null,
      };

      // Null unless the tenant turned `stockNotices.unavailable` on AND SAP did not answer.
      const outage = await this.resolvePriceOutageStockNotice({
        error, callRecorder, tenantModels, tenantKey, dealId, plant: salesOrganization,
      });

      const buildErrorAudit = () => this.buildLineItemPriceAudit({
        ...auditTrail,
        droppedCalls: callRecorder.droppedCalls,
      });

      error.lineItemPriceAudit = buildErrorAudit();

      // Only with `sellerNotes` on: why the run failed, in the terms the seller note uses. The full
      // technical error stays in `fatalError` and in the recorded calls of the audit.
      const failureCategory = sellerNotes
        ? classifyPriceFailure({
          error,
          failedCallTarget: findFailedCallTarget(callRecorder, error),
        })
        : null;
      let priceNoteRecord = null;

      if (!outage?.skip) {
        const delivery = await this.deliverPriceNote({
          sellerNotes,
          noteInput: {
            ...noteContext,
            skippedLineItems: auditTrail.rounds[0]?.skippedLineItems ?? [],
            fatalErrorMessage: error.message,
            ...(outage ? { stockUnavailableLine: outage.line } : {}),
          },
          failureCategory,
          tenantModels,
          tenantKey,
          token: hubspotToken,
          dealId,
        });

        priceNoteRecord = delivery.record;

        if (outage) {
          outage.notice.noteWritten = delivery.noteWritten === true;
        }
      }

      if (outage || priceNoteRecord) {
        // The records the next retry reads to know these notes already went out.
        const round = auditTrail.rounds[0] ?? (auditTrail.rounds[0] = {});

        if (outage) {
          round.selectedWarehouseStock = {
            ...(round.selectedWarehouseStock ?? {}),
            stockNotice: outage.notice,
          };
        }

        if (priceNoteRecord) {
          round.priceNote = priceNoteRecord;
        }

        error.lineItemPriceAudit = buildErrorAudit();
      }

      error.syncLogWebhookErrors = [
        this.buildWebhookSyncErrorEntry({
          payloadHubspot: { dealId, customer },
          payloadSap: callRecorder.calls,
          responseHubspot: null,
          responseSap: this.buildErrorResponseSnapshot(error),
        }),
      ];

      // Opt-in per tenant: without the switch every failure is redelivered by HubSpot, as before.
      if (skipFinalRedelivery && error.finalOutcome === true) {
        error.skipRedelivery = true;
      }

      throw error;
    }
  }
}

export default SyncS4LineItemPricesByPriceList;
