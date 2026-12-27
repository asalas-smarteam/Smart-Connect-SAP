import QueueHubspotWebhookEvent from '#application/use-cases/QueueHubspotWebhookEvent.js';
import { S4SalesDocumentConfigRepository } from '#infrastructure/config/S4SalesDocumentConfigRepository.js';
import { getTenantModels } from '#infrastructure/database/tenant/tenantDatabase.js';
import MongooseQueuedWebhookEventRepository from '#infrastructure/database/repositories/MongooseQueuedWebhookEventRepository.js';
import logger from '#infrastructure/logger/logger.adapter.js';
import { webhookQueueAdapter } from '#infrastructure/queue/webhook.queue.adapter.js';
import ActiveTenantSubscriptionResolver from '#infrastructure/tenants/ActiveTenantSubscriptionResolver.js';
import { createWebhookController } from '#interfaces/http/controllers/webhook.controller.js';

// Opt-in event types and how each one is switched on per tenant. deleteQuotation lives in the
// `s4SalesDocument` configuration (`deleteQuotation.enabled`); a Business One tenant has no such
// key, so it is never enabled there.
const EVENT_SWITCHES = {
  deleteQuotation: async ({ tenantKey }) => {
    const tenantModels = await getTenantModels(tenantKey);
    const config = await new S4SalesDocumentConfigRepository().getSalesDocumentConfig({ tenantModels });

    return config?.deleteQuotation?.enabled === true;
  },
};

export function buildQueueHubspotWebhookEvent(eventType = 'createDeal') {
  return new QueueHubspotWebhookEvent({
    activeTenantResolver: new ActiveTenantSubscriptionResolver(),
    webhookEventRepository: new MongooseQueuedWebhookEventRepository(),
    webhookQueue: webhookQueueAdapter,
    logger,
    eventType,
    isEventEnabled: EVENT_SWITCHES[eventType] ?? null,
  });
}

export function buildQueueHubspotCreateDealWebhook() {
  return buildQueueHubspotWebhookEvent('createDeal');
}

export function buildWebhookController(eventType = 'createDeal') {
  return createWebhookController({
    queueHubspotWebhookEvent: buildQueueHubspotWebhookEvent(eventType),
    eventType,
    logger,
  });
}

export function buildCreateDealController() {
  return buildWebhookController('createDeal');
}

export function buildCreateQuotationController() {
  return buildWebhookController('createQuotation');
}

export function buildUpdateQuotationController() {
  return buildWebhookController('updateQuotation');
}

export function buildDeleteQuotationController() {
  return buildWebhookController('deleteQuotation');
}

export function buildConvertQuotationToOrderController() {
  return buildWebhookController('convertQuotationToOrder');
}

export function buildInventoryTransferRequestController() {
  return buildWebhookController('inventoryTransferRequest');
}

export function buildPurchaseQuotationController() {
  return buildWebhookController('purchaseQuotation');
}

export default buildWebhookController;
