import ProcessHubspotConvertQuotationToOrder from '#application/use-cases/ProcessHubspotConvertQuotationToOrder.js';
import ProcessHubspotCreateQuotation from '#application/use-cases/ProcessHubspotCreateQuotation.js';
import ProcessHubspotDeleteQuotation from '#application/use-cases/ProcessHubspotDeleteQuotation.js';
import ProcessHubspotInventoryTransferRequest from '#application/use-cases/ProcessHubspotInventoryTransferRequest.js';
import ProcessHubspotPurchaseQuotation from '#application/use-cases/ProcessHubspotPurchaseQuotation.js';
import ProcessHubspotUpdateQuotation from '#application/use-cases/ProcessHubspotUpdateQuotation.js';
import ProcessHubspotWebhookEvent from '#application/use-cases/ProcessHubspotWebhookEvent.js';
import ProcessWebhookDealEventBatch from '#application/use-cases/ProcessWebhookDealEventBatch.js';
import { resolveEventPayload } from '#application/services/webhook-payload.service.js';
import { assertPort } from '#application/ports/port-validator.js';
import { BusinessPartnerPayloadStrategyPort } from '#application/ports/sap/business-partner-payload-strategy.port.js';
import BusinessPartnerPayloadStrategyFactory from '#domain/business-partners/business-partner-payload.factory.js';
import LegacyWhitelistBusinessPartnerPayloadStrategy from '#domain/business-partners/strategies/legacy-whitelist-bp-payload.strategy.js';
import FullMappedBusinessPartnerPayloadStrategy from '#domain/business-partners/strategies/full-mapped-bp-payload.strategy.js';
import MongooseDealQuotationEventRepository from '#infrastructure/database/repositories/MongooseDealQuotationEventRepository.js';
import MongooseSapDocumentLinkRepository from '#infrastructure/database/repositories/MongooseSapDocumentLinkRepository.js';
import MongooseWebhookEventProgressRepository from '#infrastructure/database/repositories/MongooseWebhookEventProgressRepository.js';
import MongooseWebhookReferenceRepository from '#infrastructure/database/repositories/MongooseWebhookReferenceRepository.js';
import TenantWebhookRuntimeRepository from '#infrastructure/database/repositories/TenantWebhookRuntimeRepository.js';
import { getWebhookFailureNotificationConfig } from '#infrastructure/config/webhookFailureNotification.config.js';
import { createSalesDocumentStrategy } from '#infrastructure/sap/salesDocuments/salesDocumentStrategyFactory.js';
import { S4SalesDocumentConfigRepository } from '#infrastructure/config/S4SalesDocumentConfigRepository.js';
import { WarehouseStockConfigRepository } from '#infrastructure/config/WarehouseStockConfigRepository.js';
import hubspotClient from '#infrastructure/hubspot/hubspot-client.adapter.js';
import HubspotWebhookAdapter from '#infrastructure/hubspot/HubspotWebhookAdapter.js';
import { buildPublishIntegrationStatus } from '#infrastructure/hubspot/dealIntegrationStatus.service.js';
import { buildNotifyCreditLimitNotice } from '#infrastructure/hubspot/creditLimitNoticeNotifier.service.js';
import { buildNotifyPriceFloorNotice } from '#infrastructure/hubspot/priceFloorNoticeNotifier.service.js';
import { buildNotifyWebhookFailure } from '#infrastructure/hubspot/webhookFailureNotifier.service.js';
import logger from '#infrastructure/logger/logger.adapter.js';
import MongooseWebhookEventRepository from '#infrastructure/repositories/MongooseWebhookEventRepository.js';
import SapWebhookInventoryTransferRequestAdapter from '#infrastructure/sap/SapWebhookInventoryTransferRequestAdapter.js';
import SapWebhookOrderAdapter from '#infrastructure/sap/SapWebhookOrderAdapter.js';
import SapWebhookPurchaseQuotationAdapter from '#infrastructure/sap/SapWebhookPurchaseQuotationAdapter.js';
import { createSapCallRecorder } from '#infrastructure/sap/sapCallRecorder.js';
import SapWebhookQuotationAdapter from '#infrastructure/sap/SapWebhookQuotationAdapter.js';
import { PermanentWebhookError } from '#shared/errors/index.js';
import {
  buildErrorResponseSnapshot,
  buildWebhookSapAudit,
  buildWebhookSyncErrorEntry,
} from '#infrastructure/sync/syncLog.service.js';

// Real, port-validated factory used by composition. The three use-cases each carry an
// inline default (see createDefaultBusinessPartnerPayloadStrategyFactory in their own
// files) that builds the same pair of strategies WITHOUT port validation, purely so those
// classes still work if constructed directly (e.g. in tests) without this composition
// wiring. Composition always supplies this explicit instance instead, which takes
// precedence over that default.
export function buildBusinessPartnerPayloadStrategyFactory() {
  return new BusinessPartnerPayloadStrategyFactory({
    legacyStrategy: assertPort(
      new LegacyWhitelistBusinessPartnerPayloadStrategy(),
      BusinessPartnerPayloadStrategyPort
    ),
    fullMappedStrategy: assertPort(
      new FullMappedBusinessPartnerPayloadStrategy(),
      BusinessPartnerPayloadStrategyPort
    ),
    logger,
  });
}

export function buildProcessHubspotWebhookEventUseCase() {
  return new ProcessHubspotWebhookEvent({
    runtimeRepository: new TenantWebhookRuntimeRepository(),
    sapOrderAdapter: new SapWebhookOrderAdapter(),
    hubspotWebhookAdapter: new HubspotWebhookAdapter(),
    webhookReferenceRepository: new MongooseWebhookReferenceRepository(),
    webhookEventProgressRepository: new MongooseWebhookEventProgressRepository(),
    businessPartnerPayloadStrategyFactory: buildBusinessPartnerPayloadStrategyFactory(),
    buildWebhookSyncErrorEntry,
    buildErrorResponseSnapshot,
    buildWebhookSapAudit,
    createSapCallRecorder,
    logger,
  });
}

export function buildProcessHubspotCreateQuotationUseCase() {
  return new ProcessHubspotCreateQuotation({
    runtimeRepository: new TenantWebhookRuntimeRepository(),
    sapOrderAdapter: new SapWebhookOrderAdapter(),
    sapQuotationAdapter: new SapWebhookQuotationAdapter(),
    hubspotWebhookAdapter: new HubspotWebhookAdapter(),
    webhookReferenceRepository: new MongooseWebhookReferenceRepository(),
    sapDocumentLinkRepository: new MongooseSapDocumentLinkRepository(),
    businessPartnerPayloadStrategyFactory: buildBusinessPartnerPayloadStrategyFactory(),
    salesDocumentStrategyFactory: createSalesDocumentStrategy,
    salesDocumentConfigRepository: new S4SalesDocumentConfigRepository(),
    warehouseStockConfigRepository: new WarehouseStockConfigRepository(),
    notifyCreditLimitNotice: buildNotifyCreditLimitNotice({
      hubspotClient,
      getWebhookFailureNotificationConfig,
      logger,
    }),
    notifyPriceFloorNotice: buildNotifyPriceFloorNotice({
      hubspotClient,
      getWebhookFailureNotificationConfig,
      logger,
    }),
    buildWebhookSyncErrorEntry,
    buildErrorResponseSnapshot,
    buildWebhookSapAudit,
    createSapCallRecorder,
    logger,
  });
}

export function buildProcessHubspotUpdateQuotationUseCase() {
  return new ProcessHubspotUpdateQuotation({
    runtimeRepository: new TenantWebhookRuntimeRepository(),
    sapQuotationAdapter: new SapWebhookQuotationAdapter(),
    sapDocumentLinkRepository: new MongooseSapDocumentLinkRepository(),
    salesDocumentStrategyFactory: createSalesDocumentStrategy,
    salesDocumentConfigRepository: new S4SalesDocumentConfigRepository(),
    warehouseStockConfigRepository: new WarehouseStockConfigRepository(),
    buildWebhookSyncErrorEntry,
    buildErrorResponseSnapshot,
    buildWebhookSapAudit,
    createSapCallRecorder,
    logger,
  });
}

export function buildProcessHubspotDeleteQuotationUseCase() {
  return new ProcessHubspotDeleteQuotation({
    runtimeRepository: new TenantWebhookRuntimeRepository(),
    sapDocumentLinkRepository: new MongooseSapDocumentLinkRepository(),
    dealQuotationEventRepository: new MongooseDealQuotationEventRepository(),
    hubspotWebhookAdapter: new HubspotWebhookAdapter(),
    salesDocumentStrategyFactory: createSalesDocumentStrategy,
    salesDocumentConfigRepository: new S4SalesDocumentConfigRepository(),
    buildWebhookSyncErrorEntry,
    buildErrorResponseSnapshot,
    buildWebhookSapAudit,
    createSapCallRecorder,
    logger,
  });
}

export function buildProcessHubspotConvertQuotationToOrderUseCase() {
  return new ProcessHubspotConvertQuotationToOrder({
    runtimeRepository: new TenantWebhookRuntimeRepository(),
    sapOrderAdapter: new SapWebhookOrderAdapter(),
    hubspotWebhookAdapter: new HubspotWebhookAdapter(),
    sapDocumentLinkRepository: new MongooseSapDocumentLinkRepository(),
    buildWebhookSyncErrorEntry,
    buildErrorResponseSnapshot,
    buildWebhookSapAudit,
    createSapCallRecorder,
    logger,
  });
}

export function buildProcessHubspotInventoryTransferRequestUseCase() {
  return new ProcessHubspotInventoryTransferRequest({
    runtimeRepository: new TenantWebhookRuntimeRepository(),
    sapOrderAdapter: new SapWebhookOrderAdapter(),
    sapInventoryTransferRequestAdapter: new SapWebhookInventoryTransferRequestAdapter(),
    hubspotWebhookAdapter: new HubspotWebhookAdapter(),
    webhookReferenceRepository: new MongooseWebhookReferenceRepository(),
    sapDocumentLinkRepository: new MongooseSapDocumentLinkRepository(),
    businessPartnerPayloadStrategyFactory: buildBusinessPartnerPayloadStrategyFactory(),
    buildWebhookSyncErrorEntry,
    buildErrorResponseSnapshot,
    buildWebhookSapAudit,
    createSapCallRecorder,
    logger,
  });
}

// Deliberately thinner than the factories above: this flow has no Business Partner step, so it
// needs no sapOrderAdapter, no webhookReferenceRepository and no payload strategy factory. Its
// CardCode is a SUPPLIER that comes from a FieldMapping — see
// purchase-quotation-builder.service.js for why reusing the BP path would be wrong here.
export function buildProcessHubspotPurchaseQuotationUseCase() {
  return new ProcessHubspotPurchaseQuotation({
    runtimeRepository: new TenantWebhookRuntimeRepository(),
    sapPurchaseQuotationAdapter: new SapWebhookPurchaseQuotationAdapter(),
    hubspotWebhookAdapter: new HubspotWebhookAdapter(),
    sapDocumentLinkRepository: new MongooseSapDocumentLinkRepository(),
    buildWebhookSyncErrorEntry,
    buildErrorResponseSnapshot,
    buildWebhookSapAudit,
    createSapCallRecorder,
    logger,
  });
}

// Routes each claimed webhook event to the right use case by its eventType. An eventType
// that is absent (legacy events queued before the field existed) falls back to the
// createDeal flow. An eventType that is present but unrecognized fails loudly instead of
// silently falling back: falling back used to route it to createDeal, which creates a real
// Sales Order in SAP -- a single typo between the route and this handler map would create
// orders for documents that were never meant to be orders.
export function buildWebhookEventDispatcher({
  processHubspotWebhookEvent = buildProcessHubspotWebhookEventUseCase(),
  processHubspotCreateQuotation = buildProcessHubspotCreateQuotationUseCase(),
  processHubspotUpdateQuotation = buildProcessHubspotUpdateQuotationUseCase(),
  processHubspotDeleteQuotation = buildProcessHubspotDeleteQuotationUseCase(),
  processHubspotConvertQuotationToOrder = buildProcessHubspotConvertQuotationToOrderUseCase(),
  processHubspotInventoryTransferRequest = buildProcessHubspotInventoryTransferRequestUseCase(),
  processHubspotPurchaseQuotation = buildProcessHubspotPurchaseQuotationUseCase(),
} = {}) {
  const handlers = {
    createDeal: processHubspotWebhookEvent,
    createQuotation: processHubspotCreateQuotation,
    updateQuotation: processHubspotUpdateQuotation,
    deleteQuotation: processHubspotDeleteQuotation,
    convertQuotationToOrder: processHubspotConvertQuotationToOrder,
    inventoryTransferRequest: processHubspotInventoryTransferRequest,
    purchaseQuotation: processHubspotPurchaseQuotation,
  };

  return async (input) => {
    const eventType = input?.event?.eventType;
    const handler = eventType ? handlers[eventType] : processHubspotWebhookEvent;

    if (!handler) {
      throw new PermanentWebhookError(`Unsupported webhook eventType: ${eventType}`);
    }

    return handler.execute(input);
  };
}

export function buildWebhookEventRepository({ WebhookEvent, batchSize }) {
  return new MongooseWebhookEventRepository({ WebhookEvent, batchSize, logger });
}

export function buildProcessWebhookDealEventBatch({
  webhookEventRepository,
  processWebhookDealEvent = buildWebhookEventDispatcher(),
  maxRetries,
  notifyWebhookFailure = buildNotifyWebhookFailure({
    hubspotClient,
    hubspotWebhookAdapter: new HubspotWebhookAdapter(),
    getWebhookFailureNotificationConfig,
    resolveEventPayload,
    logger,
  }),
  publishIntegrationStatus = buildPublishIntegrationStatus({
    hubspotClient,
    hubspotWebhookAdapter: new HubspotWebhookAdapter(),
    getWebhookFailureNotificationConfig,
    resolveEventPayload,
    logger,
  }),
} = {}) {
  return new ProcessWebhookDealEventBatch({
    webhookEventRepository,
    processWebhookDealEvent,
    logger,
    maxRetries,
    buildWebhookSyncErrorEntry,
    buildErrorResponseSnapshot,
    notifyWebhookFailure,
    publishIntegrationStatus,
  });
}
