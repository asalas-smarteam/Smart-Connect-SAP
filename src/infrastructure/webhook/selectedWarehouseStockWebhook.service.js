import hubspotAuthService from '../hubspot/hubspotAuthService.js';
import logger from '../logger/logger.js';
import B1SelectedWarehouseStockConfigRepository from '#infrastructure/config/B1SelectedWarehouseStockConfigRepository.js';
import {
  extractAssociationIds,
  fetchHubspotObject,
  resolveHubspotCredentials,
  toNonEmptyString,
} from './lineItemPriceWebhook.shared.js';

const SUPPORTED_SUBSCRIPTION = 'line_item.propertyChange';
// The selector is often chosen in the creation form, so the value is born with the line item
// and no property change is ever sent for it.
const CREATION_SUBSCRIPTION = 'line_item.creation';
// CRM_UI only: the integration's own writes arrive as INTEGRATION and must not loop.
const SUPPORTED_CHANGE_SOURCE = 'CRM_UI';
const DUPLICATE_ERROR_MESSAGE = 'Duplicate event';
const HANDLED_REASON = 'selected_warehouse_stock_synced';

function skipResult(reason, extraMeta = {}, executionId = null) {
  return {
    skip: true,
    payload: null,
    executionId,
    meta: { skipped: true, reason, ...extraMeta },
  };
}

// Handles the line-item events of the selected-warehouse dropdown: its change and the creation
// of the line item (a creation only syncs when a warehouse was already chosen). `preparePayload` returns
// `null` when the event is not for this feature (config off, another property, another source),
// so the caller keeps its original result untouched. A stock failure is thrown after the event
// was recorded as an error, which makes the controller answer an error so HubSpot retries.
export class SelectedWarehouseStockWebhookService {
  constructor({
    configRepository = new B1SelectedWarehouseStockConfigRepository(),
    syncSelectedWarehouseStock = null,
    notifyFailure = null,
    hubspotAuth = hubspotAuthService,
    resolveCredentials = resolveHubspotCredentials,
    fetchLineItem = fetchHubspotObject,
    log = logger,
  } = {}) {
    this.configRepository = configRepository;
    this.syncSelectedWarehouseStock = syncSelectedWarehouseStock;
    this.notifyFailure = notifyFailure;
    this.hubspotAuth = hubspotAuth;
    this.resolveCredentials = resolveCredentials;
    this.fetchLineItem = fetchLineItem;
    this.log = log;
  }

  async preparePayload(payload, { tenantModels, tenant, tenantKey } = {}) {
    if (
      !this.syncSelectedWarehouseStock
      || ![SUPPORTED_SUBSCRIPTION, CREATION_SUBSCRIPTION].includes(payload?.subscriptionType)
    ) {
      return null;
    }

    const isCreation = payload.subscriptionType === CREATION_SUBSCRIPTION;

    if (!isCreation && payload.changeSource !== SUPPORTED_CHANGE_SOURCE) {
      return null;
    }

    const config = await this.configRepository.getConfig({ tenantModels });

    if (
      config?.isActive !== true
      || (!isCreation && payload?.propertyName !== config.selectedWarehouseProperty)
    ) {
      return null;
    }

    const lineItemId = toNonEmptyString(payload.objectId);

    if (!lineItemId) {
      throw new Error('objectId is required');
    }

    const { LineItemPriceWebhookEvent } = tenantModels;
    const duplicate = await this.findDuplicate(LineItemPriceWebhookEvent, payload);

    if (duplicate) {
      await LineItemPriceWebhookEvent.create({
        payload,
        isSend: false,
        errorMessage: DUPLICATE_ERROR_MESSAGE,
      });

      return skipResult('duplicate_event');
    }

    const createdEvent = await LineItemPriceWebhookEvent.create({
      payload,
      isSend: false,
      errorMessage: null,
    });

    const result = await this.syncSelectedWarehouseStock.execute(
      { lineItemId, config, ...(isCreation ? { onlyWhenSelected: true } : {}) },
      { tenantModels, tenant, tenantKey }
    );

    if (result?.error) {
      await LineItemPriceWebhookEvent.updateOne(
        { _id: createdEvent._id },
        { $set: { isSend: false, errorMessage: result.error.message } }
      );
      await this.notifyStockFailure({
        payload,
        lineItemId,
        error: result.error,
        context: { tenantModels, tenant, tenantKey },
      });

      throw result.error;
    }

    await LineItemPriceWebhookEvent.updateOne(
      { _id: createdEvent._id },
      { $set: { isSend: true, errorMessage: null } }
    );

    if (isCreation && result?.selection) {
      await this.persistCreationAudit({
        LineItemPriceWebhookEvent,
        eventId: createdEvent._id,
        lineItemId,
        result,
        tenantKey,
      });
    }

    return {
      skip: true,
      payload: null,
      executionId: createdEvent._id,
      meta: {
        skipped: false,
        handled: true,
        reason: HANDLED_REASON,
        lineItemId,
        ...(result?.skipped ? { stockSkipped: result.reason ?? true } : {}),
        ...(result?.warning ? { warning: result.warning } : {}),
      },
    };
  }

  // Separate, best-effort write: a failing audit must never turn a handled event into an error
  // (that would make HubSpot retry it).
  async persistCreationAudit({
    LineItemPriceWebhookEvent, eventId, lineItemId, result, tenantKey,
  }) {
    const { outcome, attempts, rereads, waitedMs, delaysMs } = result.selection;

    try {
      await LineItemPriceWebhookEvent.updateOne(
        { _id: eventId },
        {
          $set: {
            audit: {
              selectedWarehouseStock: {
                trigger: 'creation',
                outcome,
                attempts,
                rereads,
                waitedMs,
                delaysMs,
                lineItemId,
                ...(result.skipped ? { reason: result.reason } : {}),
                ...(result.written !== undefined ? { written: result.written } : {}),
                ...(result.warning ? { warning: result.warning } : {}),
              },
            },
          },
        }
      );
    } catch (auditError) {
      this.log.warn?.({
        msg: 'Could not persist the selected warehouse stock creation audit',
        tenantKey,
        lineItemId,
        error: auditError?.message,
      });
    }
  }

  // An event that ended in error is deliberately NOT a duplicate: HubSpot retries it and it
  // has to run again. Only successful or in-flight events count.
  async findDuplicate(LineItemPriceWebhookEvent, payload) {
    if (payload.subscriptionType === CREATION_SUBSCRIPTION) {
      return LineItemPriceWebhookEvent.findOne({
        'payload.objectId': payload.objectId,
        'payload.subscriptionType': CREATION_SUBSCRIPTION,
        'payload.occurredAt': payload.occurredAt,
        $or: [{ isSend: true }, { errorMessage: null }],
      }).select({ _id: 1 }).lean();
    }

    return LineItemPriceWebhookEvent.findOne({
      'payload.objectId': payload.objectId,
      'payload.sourceId': payload.sourceId,
      'payload.propertyName': payload.propertyName,
      'payload.propertyValue': payload.propertyValue,
      'payload.occurredAt': payload.occurredAt,
      $or: [{ isSend: true }, { errorMessage: null }],
    }).select({ _id: 1 }).lean();
  }

  // Best effort: never masks the stock error being reported.
  async notifyStockFailure({ payload, lineItemId, error, context }) {
    if (!this.notifyFailure) {
      return;
    }

    try {
      const credentials = await this.resolveCredentials(context.tenantModels, context.tenant);
      const token = await this.hubspotAuth.getAccessToken(
        credentials.clientConfigId,
        credentials,
        context.tenantModels
      );
      const lineItem = await this.fetchLineItem(token, 'line_items', lineItemId, {
        associations: ['deals'],
      });
      const dealId = extractAssociationIds(lineItem, 'deals')[0] ?? null;

      await this.notifyFailure({
        tenantModels: context.tenantModels,
        tenantKey: context.tenantKey,
        token,
        dealId,
        error,
        warehouseCode: toNonEmptyString(payload.propertyValue),
        lineItemId,
        attemptNumber: payload.attemptNumber,
      });
    } catch (noteError) {
      this.log.warn?.({
        msg: 'Could not prepare the selected warehouse stock failure note',
        tenantKey: context.tenantKey,
        lineItemId,
        error: noteError?.message,
      });
    }
  }
}

export default SelectedWarehouseStockWebhookService;
