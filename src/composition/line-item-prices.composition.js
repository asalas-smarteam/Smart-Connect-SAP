import SyncLineItemPrices from '#application/use-cases/SyncLineItemPrices.js';
import HubspotLineItemPriceClient from '#infrastructure/external-services/HubspotLineItemPriceClient.js';
import SapLineItemPriceClient from '#infrastructure/external-services/SapLineItemPriceClient.js';
import SapDiscountClient from '#infrastructure/external-services/SapDiscountClient.js';
import { createSapCallRecorder } from '#infrastructure/sap/sapCallRecorder.js';
import TenantLineItemPriceConfigRepository from '#infrastructure/repositories/TenantLineItemPriceConfigRepository.js';
import logger from '#infrastructure/logger/logger.js';
import syncLogAdapter from '#infrastructure/sync/SyncLogAdapter.js';
import requestTenantModelsAdapter from '#infrastructure/tenants/RequestTenantModelsAdapter.js';
import { LineItemPriceWebhookPayloadAdapter } from '#infrastructure/webhook/LineItemPriceWebhookPayloadAdapter.js';
import { SelectedWarehouseStockWebhookService } from '#infrastructure/webhook/selectedWarehouseStockWebhook.service.js';
import SyncSelectedWarehouseStock from '#application/use-cases/SyncSelectedWarehouseStock.js';
import B1SelectedWarehouseStockConfigRepository from '#infrastructure/config/B1SelectedWarehouseStockConfigRepository.js';
import { buildNotifySelectedWarehouseStockFailure } from '#infrastructure/hubspot/selectedWarehouseStockFailureNotifier.service.js';
import { getWebhookFailureNotificationConfig } from '#infrastructure/config/webhookFailureNotification.config.js';
import * as hubspotClient from '#infrastructure/hubspot/hubspotClient.js';
import {
  buildErrorResponseSnapshot,
  buildLineItemPriceAudit,
  buildWebhookSyncErrorEntry,
} from '#infrastructure/sync/syncLog.service.js';

export function buildSyncLineItemPrices({
  syncLogGateway,
  buildErrorResponse = buildErrorResponseSnapshot,
  buildWebhookErrorEntry = buildWebhookSyncErrorEntry,
} = {}) {
  return new SyncLineItemPrices({
    credentialRepository: new TenantLineItemPriceConfigRepository(),
    sapPriceClient: new SapLineItemPriceClient(),
    hubspotPriceClient: new HubspotLineItemPriceClient(),
    sapDiscountClient: new SapDiscountClient(),
    createSapCallRecorder,
    buildErrorResponseSnapshot: syncLogGateway
      ? (error) => syncLogGateway.buildErrorResponseSnapshot(error)
      : buildErrorResponse,
    buildWebhookSyncErrorEntry: syncLogGateway
      ? (entry) => syncLogGateway.buildWebhookSyncErrorEntry(entry)
      : buildWebhookErrorEntry,
    buildLineItemPriceAudit,
    logger,
  });
}

export function buildSelectedWarehouseStockWebhookService() {
  return new SelectedWarehouseStockWebhookService({
    configRepository: new B1SelectedWarehouseStockConfigRepository(),
    syncSelectedWarehouseStock: new SyncSelectedWarehouseStock({
      credentialRepository: new TenantLineItemPriceConfigRepository(),
      sapPriceClient: new SapLineItemPriceClient(),
      hubspotPriceClient: new HubspotLineItemPriceClient(),
      logger,
    }),
    notifyFailure: buildNotifySelectedWarehouseStockFailure({
      hubspotClient,
      getWebhookFailureNotificationConfig,
      logger,
    }),
    log: logger,
  });
}

// The adapter only consults the selected-warehouse service for events the price strategy
// already discards as unsupported, so the other webhook paths are unchanged.
export function buildLineItemPriceWebhookPayloadAdapter() {
  return new LineItemPriceWebhookPayloadAdapter({
    selectedWarehouseStockService: buildSelectedWarehouseStockWebhookService(),
  });
}

export function buildLineItemPriceControllerDependencies({
  tenantModelsResolver = requestTenantModelsAdapter,
  webhookPayload = buildLineItemPriceWebhookPayloadAdapter(),
  syncLogGateway = syncLogAdapter,
  syncLineItemPrices,
} = {}) {
  return {
    tenantModelsResolver,
    webhookPayload,
    syncLogGateway,
    syncLineItemPrices:
      syncLineItemPrices || buildSyncLineItemPrices({ syncLogGateway }),
  };
}

export default buildSyncLineItemPrices;
