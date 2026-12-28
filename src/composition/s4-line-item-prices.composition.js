import SyncS4LineItemPricesByPriceList from '#application/use-cases/SyncS4LineItemPricesByPriceList.js';
import HubspotLineItemPriceClient from '#infrastructure/external-services/HubspotLineItemPriceClient.js';
import S4PriceListClient from '#infrastructure/sap/S4PriceListClient.js';
import S4ExchangeRateReader from '#infrastructure/sap/currency/S4ExchangeRateReader.js';
import TenantLineItemPriceConfigRepository from '#infrastructure/repositories/TenantLineItemPriceConfigRepository.js';
import { createSapTransport } from '#infrastructure/sap/transport/sapTransportFactory.js';
import { createSapCallRecorder } from '#infrastructure/sap/sapCallRecorder.js';
import { SAP_FLAVORS } from '#domain/sap/sap-flavor.constants.js';
import * as hubspotClient from '#infrastructure/hubspot/hubspotClient.js';
import { buildNotifyLineItemPriceOutcome } from '#infrastructure/hubspot/lineItemPriceNoteNotifier.service.js';
import { getWebhookFailureNotificationConfig } from '#infrastructure/config/webhookFailureNotification.config.js';
import logger from '#infrastructure/logger/logger.js';
import S4LineItemStockAdapter from '#infrastructure/sap/products/S4LineItemStockAdapter.js';
import S4SelectedWarehouseStockAdapter from '#infrastructure/sap/products/S4SelectedWarehouseStockAdapter.js';
import S4SelectedWarehouseBatchAdapter from '#infrastructure/sap/products/S4SelectedWarehouseBatchAdapter.js';
import SelectedWarehouseStockConfigRepository from '#infrastructure/config/SelectedWarehouseStockConfigRepository.js';
import LineItemStockNoticeHistoryRepository from '#infrastructure/repositories/LineItemStockNoticeHistoryRepository.js';
import syncLogAdapter from '#infrastructure/sync/SyncLogAdapter.js';
import requestTenantModelsAdapter from '#infrastructure/tenants/RequestTenantModelsAdapter.js';
import s4PriceListLineItemPriceWebhookService from '#infrastructure/webhook/s4PriceListLineItemPriceWebhook.service.js';
import {
  buildErrorResponseSnapshot,
  buildLineItemPriceAudit,
  buildWebhookSyncErrorEntry,
} from '#infrastructure/sync/syncLog.service.js';

// El transporte se arma por invocación porque las credenciales son del tenant que llega en el
// request, no de la composición: mismo criterio que S4ContactEnrichmentAdapter.
export function createS4PriceListClient({ sapConfig }) {
  return new S4PriceListClient({
    transport: createSapTransport({ sapFlavor: SAP_FLAVORS.S4, config: sapConfig }),
  });
}

// Same per-invocation transport as the price list client. Only used with
// `s4PriceList.currencyConversion` on.
export function createS4ExchangeRateReader({ sapConfig }) {
  return new S4ExchangeRateReader({
    transport: createSapTransport({ sapFlavor: SAP_FLAVORS.S4, config: sapConfig }),
  });
}

export function buildSyncS4LineItemPrices({
  syncLogGateway,
  listWritablePropertyNames = hubspotClient.listWritablePropertyNames,
} = {}) {
  return new SyncS4LineItemPricesByPriceList({
    credentialRepository: new TenantLineItemPriceConfigRepository(),
    createPriceListClient: createS4PriceListClient,
    // Explicit, like the pieces below: without it the conversion option would silently do nothing.
    createExchangeRateReader: createS4ExchangeRateReader,
    hubspotPriceClient: new HubspotLineItemPriceClient(),
    buildErrorResponseSnapshot: syncLogGateway
      ? (error) => syncLogGateway.buildErrorResponseSnapshot(error)
      : buildErrorResponseSnapshot,
    buildWebhookSyncErrorEntry: syncLogGateway
      ? (entry) => syncLogGateway.buildWebhookSyncErrorEntry(entry)
      : buildWebhookSyncErrorEntry,
    buildLineItemPriceAudit,
    createSapCallRecorder,
    // Misma llave de config (`requireMessageHS`) y mismo par createNote+associate que el aviso
    // de fallo de los webhooks de cotización: para el tenant es una sola cosa que se prende.
    notifyLineItemPriceOutcome: buildNotifyLineItemPriceOutcome({
      hubspotClient,
      getWebhookFailureNotificationConfig,
      logger,
    }),
    // Explícito y no por default del constructor: el patrón del default silencioso ya dejó
    // dependencias sin cablear tres veces en este repo, y esta decide la fecha con la que se
    // filtra la vigencia de las condiciones en SAP.
    dateProvider: () => new Date(),
    // Explicit for the same reason: without them the use case runs but never writes stock.
    // The stock resolver is a no-op for tenants without the S/4 warehouse stock configuration.
    lineItemStockResolver: new S4LineItemStockAdapter(),
    // HubSpot rejects the whole batch when one property does not exist, so the stock properties
    // are filtered against the writable line item properties of the portal.
    listWritableLineItemPropertyNames: ({ token }) => listWritablePropertyNames(token, 'line_item'),
    // Selected-warehouse stock (opt-in per tenant via the `s4SelectedWarehouseStock` config; both
    // are no-ops for tenants without it). Explicit for the same reason as the pieces above.
    selectedWarehouseConfigRepository: new SelectedWarehouseStockConfigRepository(),
    selectedWarehouseStockResolver: new S4SelectedWarehouseStockAdapter(),
    // Batch expiry of the selected warehouse (opt-in via `batchExpiry` inside that same config).
    selectedWarehouseBatchResolver: new S4SelectedWarehouseBatchAdapter(),
    // Previous stock notice of the deal, so the same notice is not written twice (opt-in via
    // `stockNotices` inside that same config). Explicit: without it the notice repeats every event.
    stockNoticeHistory: new LineItemStockNoticeHistoryRepository(),
    logger,
  });
}

export function buildS4LineItemPriceControllerDependencies({
  tenantModelsResolver = requestTenantModelsAdapter,
  webhookPayload = s4PriceListLineItemPriceWebhookService,
  syncLogGateway = syncLogAdapter,
  syncLineItemPrices,
} = {}) {
  return {
    tenantModelsResolver,
    webhookPayload,
    syncLogGateway,
    syncLineItemPrices: syncLineItemPrices || buildSyncS4LineItemPrices({ syncLogGateway }),
  };
}

export default buildSyncS4LineItemPrices;
