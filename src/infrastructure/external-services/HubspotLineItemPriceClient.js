import logger from '../logger/logger.js';
import hubspotAuthService from '../hubspot/hubspotAuthService.js';
import * as hubspotClient from '../hubspot/hubspotClient.js';
import { runWithRetry } from '#shared/utils/retry.js';
import { buildExclusiveDiscountProperties } from '#domain/products/discount-properties.service.js';
import {
  readDealLineItemIds,
  readLineItems,
} from '#infrastructure/webhook/lineItemPriceWebhook.shared.js';

function toNonEmptyString(value) {
  const normalized = String(value ?? '').trim();
  return normalized || null;
}

function normalizeNumber(value, fallback = 0) {
  const normalized = Number(String(value ?? '').trim());
  return Number.isFinite(normalized) ? normalized : fallback;
}

function normalizeQuantity(value) {
  const normalized = normalizeNumber(value, 0);
  return normalized > 0 ? normalized : 1;
}

function roundCurrency(value) {
  return Math.round((normalizeNumber(value, 0) + Number.EPSILON) * 100) / 100;
}

// omitDiscount: el flujo dealPriceList no gestiona descuentos (los maneja HubSpot
// nativamente), por lo que no debe escribir la propiedad discount.
// additionalProperties: propiedades extra por línea (safe_price_value, lista usada).
function buildDiscountProperties(lineItem, taxRateGroupId) {
  if (lineItem.omitDiscount === true) {
    return {};
  }

  if (toNonEmptyString(lineItem._discountHsProperty)) {
    // Blanks whichever of discount / hs_discount_percentage is not the
    // configured one; HubSpot refuses a line item carrying both.
    return buildExclusiveDiscountProperties(
      lineItem._discountHsProperty,
      String(normalizeNumber(lineItem.Discount ?? lineItem.discount, 0))
    );
  }

  return taxRateGroupId
    ? {}
    : { discount: String(normalizeNumber(lineItem.Discount ?? lineItem.discount, 0)) };
}

function buildHubspotBatchPayload(enrichedLineItems) {
  return {
    inputs: enrichedLineItems.map((lineItem) => {
      const taxRateGroupId = toNonEmptyString(lineItem.tax ?? lineItem.HSCode);

      return {
        id: String(lineItem.id),
        properties: {
          // keepPrice: the seller typed this price, so it is not sent back (rounding would change it).
          ...(lineItem.keepPrice === true
            ? {}
            : { price: String(roundCurrency(lineItem.Price ?? 0)) }),
          ...(toNonEmptyString(lineItem.originalPriceTargetProperty)
            ? {
              [lineItem.originalPriceTargetProperty]: String(roundCurrency(lineItem.originalPrice ?? 0)),
            }
            : {}),
          // `keepQuantity` is set only by the S/4 recalculation when the tenant turned on
          // s4PriceList.preserveQuantity: the seller's quantity is not written, so it is not
          // changed. Every other caller (SAP B1 included) never sets it and keeps the old rule.
          ...(lineItem.keepQuantity === true
            ? {}
            : { quantity: String(normalizeQuantity(lineItem.quantity ?? lineItem.Quantity)) }),
          ...buildDiscountProperties(lineItem, taxRateGroupId),
          ...(taxRateGroupId ? { hs_tax_rate_group_id: taxRateGroupId } : {}),
          ...(lineItem.warehouseStockProperties || {}),
          ...(lineItem.additionalProperties || {}),
        },
      };
    }),
  };
}

function buildHubspotProductBatchPayload(enrichedLineItems, productsBySku) {
  return {
    inputs: enrichedLineItems
      .filter((lineItem, index, items) => items.findIndex((item) => item.itemCode === lineItem.itemCode) === index)
      .map((lineItem) => {
        const productId = productsBySku.get(lineItem.itemCode);
        if (!productId) {
          return null;
        }

        return {
          id: String(productId),
          properties: {
            ...(lineItem.warehouseStockProperties || {}),
          },
        };
      })
      .filter(Boolean),
  };
}

function buildHubspotDealPayload(totalAmount) {
  return {
    properties: {
      amount: String(roundCurrency(totalAmount)),
    },
  };
}

async function findHubspotProductBySku({ token, sku, tenantKey }) {
  return runWithRetry(
    () => hubspotClient.findProductBySKU(token, sku),
    {
      retries: 1,
      delayMs: 500,
      onError: async (error, attempt) => {
        logger.warn({
          msg: 'HubSpot product search by SKU failed',
          tenantKey,
          sku,
          attempt: attempt + 1,
          error: error.message,
          status: error?.details?.status ?? error?.response?.status ?? null,
        });
      },
    }
  );
}

export class HubspotLineItemPriceClient {
  async getAccessToken({ hubspotCredentials, tenantModels }) {
    return hubspotAuthService.getAccessToken(
      hubspotCredentials.clientConfigId,
      hubspotCredentials,
      tenantModels
    );
  }

  async fetchObject({ token, objectType, objectId, properties = [], associations = [] }) {
    const params = {};

    if (properties.length > 0) {
      params.properties = properties.join(',');
    }

    if (associations.length > 0) {
      params.associations = associations.join(',');
    }

    return hubspotClient.hubspotGet(
      token,
      `/crm/v3/objects/${objectType}/${encodeURIComponent(String(objectId))}`,
      params
    );
  }

  // Delega en la única implementación del lector tolerante. Existe como método del puerto
  // para que SyncLineItemPrices la alcance sin que application importe infrastructure.
  async readLineItems({ token, lineItemIds, extraProperties = [] }) {
    return readLineItems({ token, lineItemIds, extraProperties });
  }

  async readDealLineItemIds({ token, dealId }) {
    return readDealLineItemIds({ token, dealId });
  }

  async updateLineItems({ token, enrichedLineItems, tenantKey }) {
    const batchPayload = buildHubspotBatchPayload(enrichedLineItems);

    logger.info({
      msg: 'Updating HubSpot line items with SAP prices',
      tenantKey,
      count: batchPayload.inputs.length,
    });

    const response = await runWithRetry(
      () => hubspotClient.batchUpdateLineItems(token, batchPayload),
      {
        retries: 1,
        delayMs: 500,
        onError: async (error, attempt) => {
          logger.warn({
            msg: 'HubSpot line item batch update failed',
            tenantKey,
            count: batchPayload.inputs.length,
            attempt: attempt + 1,
            error: error.message,
            status: error?.details?.status ?? error?.response?.status ?? null,
          });
        },
      }
    );

    logger.info({
      msg: 'HubSpot line items updated with SAP prices',
      tenantKey,
      count: batchPayload.inputs.length,
      updatedCount: Array.isArray(response?.results)
        ? response.results.length
        : batchPayload.inputs.length,
    });

    return {
      payload: batchPayload,
      response,
    };
  }

  // Writes only the given properties of one line item. updateLineItems cannot be reused:
  // it always writes price and quantity.
  async updateLineItemProperties({ token, lineItemId, properties, tenantKey }) {
    const batchPayload = {
      inputs: [{ id: String(lineItemId), properties: { ...properties } }],
    };

    const response = await runWithRetry(
      () => hubspotClient.batchUpdateLineItems(token, batchPayload),
      {
        retries: 1,
        delayMs: 500,
        onError: async (error, attempt) => {
          logger.warn({
            msg: 'HubSpot line item properties update failed',
            tenantKey,
            lineItemId,
            attempt: attempt + 1,
            error: error.message,
            status: error?.details?.status ?? error?.response?.status ?? null,
          });
        },
      }
    );

    return {
      payload: batchPayload,
      response,
    };
  }

  // callRecorder: the audit recorder created (per webhook call) by SyncLineItemPrices. It is
  // an application-layer concept, so this client cannot import its noop default -- the
  // transparent inline default below keeps this method usable standalone (e.g. the
  // dealPriceList route, tests) without depending on `application`.
  async updateProducts({ token, enrichedLineItems, tenantKey, callRecorder = { record: (_options, run) => run() } }) {
    const uniqueItemCodes = enrichedLineItems
      .map((lineItem) => lineItem.itemCode)
      .filter(Boolean)
      .filter((itemCode, index, items) => items.indexOf(itemCode) === index);
    const productsBySku = new Map();

    for (const itemCode of uniqueItemCodes) {
      // Sequential search avoids burst rate-limit against HubSpot search API.
      // Recorded on its own entry (real endpoint: POST /crm/v3/objects/products/search) so a
      // search failure isn't misattributed to the batch/update call that wraps this method.
      // eslint-disable-next-line no-await-in-loop
      const product = await callRecorder.record(
        { target: 'hubspot', method: 'POST', path: '/crm/v3/objects/products/search' },
        () => findHubspotProductBySku({
          token,
          sku: itemCode,
          tenantKey,
        })
      );

      const productId = toNonEmptyString(product?.id);
      if (productId) {
        productsBySku.set(itemCode, productId);
      }
    }

    const batchPayload = buildHubspotProductBatchPayload(enrichedLineItems, productsBySku);

    if (batchPayload.inputs.length === 0) {
      logger.info({
        msg: 'No HubSpot products found to update stock',
        tenantKey,
        requestedCount: uniqueItemCodes.length,
      });

      return {
        payload: batchPayload,
        response: { results: [] },
      };
    }

    logger.info({
      msg: 'Updating HubSpot products with SAP stock',
      tenantKey,
      count: batchPayload.inputs.length,
    });

    const response = await runWithRetry(
      () => hubspotClient.batchUpdateProducts(token, batchPayload),
      {
        retries: 1,
        delayMs: 500,
        onError: async (error, attempt) => {
          logger.warn({
            msg: 'HubSpot product batch update failed',
            tenantKey,
            count: batchPayload.inputs.length,
            attempt: attempt + 1,
            error: error.message,
            status: error?.details?.status ?? error?.response?.status ?? null,
          });
        },
      }
    );

    logger.info({
      msg: 'HubSpot products updated with SAP stock',
      tenantKey,
      count: batchPayload.inputs.length,
      updatedCount: Array.isArray(response?.results)
        ? response.results.length
        : batchPayload.inputs.length,
    });

    return {
      payload: batchPayload,
      response,
    };
  }

  async updateDealAmount({ token, dealId, totalAmount, tenantKey }) {
    const dealPayload = buildHubspotDealPayload(totalAmount);

    logger.info({
      msg: 'Updating HubSpot deal total from SAP prices',
      tenantKey,
      dealId,
      totalAmount: roundCurrency(totalAmount),
    });

    const response = await runWithRetry(
      () => hubspotClient.updateDeal(token, dealId, dealPayload),
      {
        retries: 1,
        delayMs: 500,
        onError: async (error, attempt) => {
          logger.warn({
            msg: 'HubSpot deal total update failed',
            tenantKey,
            dealId,
            totalAmount: roundCurrency(totalAmount),
            attempt: attempt + 1,
            error: error.message,
            status: error?.details?.status ?? error?.response?.status ?? null,
          });
        },
      }
    );

    logger.info({
      msg: 'HubSpot deal total updated from SAP prices',
      tenantKey,
      dealId,
      totalAmount: roundCurrency(totalAmount),
    });

    return {
      payload: dealPayload,
      response,
    };
  }
}

export default HubspotLineItemPriceClient;
