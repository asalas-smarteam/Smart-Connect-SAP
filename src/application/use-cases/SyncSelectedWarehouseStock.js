import { findB1WarehouseInStock } from '#domain/warehouses/b1-selected-warehouse-stock.service.js';
import {
  B1_SELECTED_WAREHOUSE_SELECTION_OUTCOMES as OUTCOMES,
  B1_SELECTED_WAREHOUSE_SKIP_REASONS,
  B1_SELECTED_WAREHOUSE_STOCK_WARNING_CODES,
} from '#domain/warehouses/b1-selected-warehouse-stock.constants.js';
import { toNonEmptyString } from '#shared/utils/string.utils.js';

const SAP_SELECT_FIELDS = ['ItemWarehouseInfoCollection'];
const DEFAULT_REREAD_DELAYS_MS = Object.freeze([1000, 1500]);
const defaultSleeper = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Writes the raw InStock of the warehouse chosen on a line item into one line-item property.
// It never throws for SAP/HubSpot failures: it returns { error, warning } so the webhook layer
// can answer an error response (HubSpot retries) while skips stay successful results.
export class SyncSelectedWarehouseStock {
  constructor({
    credentialRepository,
    sapPriceClient,
    hubspotPriceClient,
    logger = { warn: () => {}, info: () => {} },
    sleeper = defaultSleeper,
    rereadDelaysMs = DEFAULT_REREAD_DELAYS_MS,
  }) {
    this.credentialRepository = credentialRepository;
    this.sapPriceClient = sapPriceClient;
    this.hubspotPriceClient = hubspotPriceClient;
    this.logger = logger;
    this.sleeper = sleeper;
    this.rereadDelaysMs = [...rereadDelaysMs];
  }

  // `onlyWhenSelected`: a line item without a chosen warehouse is left untouched (no write), used
  // when the event is not a change of the selector, such as the creation of the line item.
  async execute({ lineItemId, config, onlyWhenSelected = false }, { tenantModels, tenant, tenantKey } = {}) {
    const stockProperty = config?.stockProperty;
    const selectorProperty = config?.selectedWarehouseProperty;
    const id = toNonEmptyString(lineItemId);

    if (config?.isActive !== true || !stockProperty || !selectorProperty || !id) {
      return { skipped: true, reason: 'not_configured' };
    }

    let token;

    try {
      const hubspotCredentials = await this.credentialRepository.resolveHubspotCredentials({
        tenantModels,
        tenant,
      });
      token = await this.hubspotPriceClient.getAccessToken({ hubspotCredentials, tenantModels });

      // The selector is read live: the webhook payload can be stale. On creation an empty read
      // may only be read-after-write lag, so it is retried a few times before giving up.
      const delaysMs = [];
      let lineItem;
      let warehouseCode;

      for (;;) {
        lineItem = await this.hubspotPriceClient.fetchObject({
          token,
          objectType: 'line_items',
          objectId: id,
          properties: ['hs_sku', selectorProperty],
        });
        warehouseCode = toNonEmptyString(lineItem?.properties?.[selectorProperty]);

        if (warehouseCode || !onlyWhenSelected || delaysMs.length >= this.rereadDelaysMs.length) {
          break;
        }

        const delayMs = this.rereadDelaysMs[delaysMs.length];
        delaysMs.push(delayMs);
        await this.sleeper(delayMs);
      }

      const selection = onlyWhenSelected
        ? this.#buildSelection({ found: Boolean(warehouseCode), delaysMs })
        : null;
      const withSelection = (result) => (selection ? { ...result, selection } : result);

      if (selection && delaysMs.length > 0) {
        this.logger.info?.({
          msg: warehouseCode
            ? 'Selected warehouse found on a re-read after line item creation'
            : 'No selected warehouse after re-reading the created line item',
          outcome: selection.outcome,
          tenantKey,
          lineItemId: id,
          attempts: selection.attempts,
          waitedMs: selection.waitedMs,
        });
      }

      if (!warehouseCode && onlyWhenSelected) {
        return withSelection({
          skipped: true,
          reason: B1_SELECTED_WAREHOUSE_SKIP_REASONS.NO_SELECTION_AFTER_RETRIES,
          lineItemId: id,
        });
      }

      if (!warehouseCode) {
        await this.#write({ token, id, stockProperty, value: '', tenantKey });
        return { written: '', lineItemId: id };
      }

      const itemCode = toNonEmptyString(lineItem?.properties?.hs_sku);

      if (!itemCode) {
        throw new Error(`Line item ${id} has no hs_sku to resolve its SAP item`);
      }

      const sapCredentials = await this.credentialRepository.resolveSapCredentials({
        tenantModels,
        hubspotCredentials,
      });
      const sapCredentialsData = typeof sapCredentials?.toObject === 'function'
        ? sapCredentials.toObject()
        : sapCredentials;
      const sapItemData = await this.sapPriceClient.fetchItemPrices({
        sapConfig: { ...sapCredentialsData, tenantKey },
        itemCode,
        tenantKey,
        selectFields: SAP_SELECT_FIELDS,
      });
      const { found, inStock } = findB1WarehouseInStock(
        sapItemData?.ItemWarehouseInfoCollection,
        warehouseCode,
      );

      if (!found) {
        this.logger.warn({
          msg: 'Selected warehouse not found on the SAP item; clearing stock',
          code: B1_SELECTED_WAREHOUSE_STOCK_WARNING_CODES.NOT_IN_ITEM,
          tenantKey,
          lineItemId: id,
          itemCode,
          warehouseCode,
        });
        await this.#write({ token, id, stockProperty, value: '', tenantKey });
        return withSelection({
          written: '',
          lineItemId: id,
          warning: B1_SELECTED_WAREHOUSE_STOCK_WARNING_CODES.NOT_IN_ITEM,
        });
      }

      const value = String(inStock);
      await this.#write({ token, id, stockProperty, value, tenantKey });
      return withSelection({ written: value, lineItemId: id });
    } catch (error) {
      this.logger.warn({
        msg: 'Selected warehouse stock sync failed',
        code: B1_SELECTED_WAREHOUSE_STOCK_WARNING_CODES.FAILED,
        tenantKey,
        lineItemId: id,
        error: error?.message,
      });
      await this.#clearBestEffort({ token, id, stockProperty, tenantKey });
      return {
        lineItemId: id,
        warning: B1_SELECTED_WAREHOUSE_STOCK_WARNING_CODES.FAILED,
        error,
      };
    }
  }

  #buildSelection({ found, delaysMs }) {
    const rereads = delaysMs.length;
    let outcome = OUTCOMES.NO_SELECTION_AFTER_RETRIES;

    if (found) {
      outcome = rereads === 0 ? OUTCOMES.FOUND_ON_FIRST_READ : OUTCOMES.FOUND_ON_REREAD;
    }

    return {
      outcome,
      attempts: rereads + 1,
      rereads,
      waitedMs: delaysMs.reduce((total, ms) => total + ms, 0),
      delaysMs: [...delaysMs],
    };
  }

  async #write({ token, id, stockProperty, value, tenantKey }) {
    await this.hubspotPriceClient.updateLineItemProperties({
      token,
      lineItemId: id,
      properties: { [stockProperty]: value },
      tenantKey,
    });
  }

  async #clearBestEffort({ token, id, stockProperty, tenantKey }) {
    if (!token) {
      return;
    }

    try {
      await this.#write({ token, id, stockProperty, value: '', tenantKey });
    } catch {
      // Best effort: the original failure is what gets reported.
    }
  }
}

export default SyncSelectedWarehouseStock;
