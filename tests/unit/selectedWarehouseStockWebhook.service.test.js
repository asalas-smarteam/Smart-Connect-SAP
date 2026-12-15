import { jest } from '@jest/globals';
import { SelectedWarehouseStockWebhookService } from '../../src/infrastructure/webhook/selectedWarehouseStockWebhook.service.js';

const ACTIVE_CONFIG = {
  isActive: true,
  selectedWarehouseProperty: 'bodega_seleccionada',
  stockProperty: 'stock',
};

function buildPayload(overrides = {}) {
  return {
    objectId: 555,
    eventId: 'evt-1',
    sourceId: 'userId:1',
    subscriptionType: 'line_item.propertyChange',
    propertyName: 'bodega_seleccionada',
    propertyValue: 'ALM-0002',
    changeSource: 'CRM_UI',
    occurredAt: 1700000000000,
    attemptNumber: 0,
    ...overrides,
  };
}

function buildEventModel({ duplicate = null } = {}) {
  return {
    findOne: jest.fn().mockReturnValue({
      select: () => ({ lean: () => Promise.resolve(duplicate) }),
    }),
    create: jest.fn().mockResolvedValue({ _id: 'evt-doc-1' }),
    updateOne: jest.fn().mockResolvedValue({}),
  };
}

function buildService({ config = ACTIVE_CONFIG, useCaseResult = { written: '7', lineItemId: '555' } } = {}) {
  const configRepository = { getConfig: jest.fn().mockResolvedValue(config) };
  const syncSelectedWarehouseStock = { execute: jest.fn().mockResolvedValue(useCaseResult) };
  const notifyFailure = jest.fn().mockResolvedValue(undefined);
  const hubspotAuth = { getAccessToken: jest.fn().mockResolvedValue('tok') };
  const resolveCredentials = jest.fn().mockResolvedValue({ clientConfigId: 'cc1' });
  const fetchLineItem = jest.fn().mockResolvedValue({
    associations: { deals: { results: [{ id: '999' }] } },
  });
  const service = new SelectedWarehouseStockWebhookService({
    configRepository,
    syncSelectedWarehouseStock,
    notifyFailure,
    hubspotAuth,
    resolveCredentials,
    fetchLineItem,
    log: { warn: jest.fn(), error: jest.fn() },
  });

  return { service, configRepository, syncSelectedWarehouseStock, notifyFailure, fetchLineItem };
}

function buildContext(eventModel) {
  return {
    tenantModels: { LineItemPriceWebhookEvent: eventModel },
    tenant: { client: {} },
    tenantKey: 'tenant_1',
  };
}

describe('SelectedWarehouseStockWebhookService', () => {
  it('returns null (not handled) without touching Mongo when the config is off', async () => {
    const { service, syncSelectedWarehouseStock } = buildService({ config: { isActive: false } });
    const eventModel = buildEventModel();

    const result = await service.preparePayload(buildPayload(), buildContext(eventModel));

    expect(result).toBeNull();
    expect(syncSelectedWarehouseStock.execute).not.toHaveBeenCalled();
    expect(eventModel.findOne).not.toHaveBeenCalled();
    expect(eventModel.create).not.toHaveBeenCalled();
  });

  it.each([
    ['another property', { propertyName: 'lista_de_precios' }],
    ['another subscription type', { subscriptionType: 'deal.propertyChange' }],
    ['a non CRM_UI change source', { changeSource: 'INTEGRATION' }],
    ['an API change source', { changeSource: 'API' }],
  ])('returns null for %s', async (_label, overrides) => {
    const { service, syncSelectedWarehouseStock } = buildService();
    const eventModel = buildEventModel();

    const result = await service.preparePayload(buildPayload(overrides), buildContext(eventModel));

    expect(result).toBeNull();
    expect(syncSelectedWarehouseStock.execute).not.toHaveBeenCalled();
    expect(eventModel.create).not.toHaveBeenCalled();
  });

  it('runs the use case for a matching event, records it and marks it sent', async () => {
    const { service, syncSelectedWarehouseStock } = buildService();
    const eventModel = buildEventModel();
    const context = buildContext(eventModel);

    const result = await service.preparePayload(buildPayload(), context);

    expect(syncSelectedWarehouseStock.execute).toHaveBeenCalledWith(
      { lineItemId: '555', config: ACTIVE_CONFIG },
      { tenantModels: context.tenantModels, tenant: context.tenant, tenantKey: 'tenant_1' }
    );
    expect(eventModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ payload: buildPayload(), isSend: false, errorMessage: null })
    );
    expect(eventModel.updateOne).toHaveBeenCalledWith(
      { _id: 'evt-doc-1' },
      { $set: { isSend: true, errorMessage: null } }
    );
    expect(result).toEqual(
      expect.objectContaining({
        skip: true,
        payload: null,
        executionId: 'evt-doc-1',
        meta: expect.objectContaining({ handled: true, lineItemId: '555' }),
      })
    );
  });

  it('dedupes on the event identity but never against events that ended in error', async () => {
    const { service, syncSelectedWarehouseStock } = buildService();
    const eventModel = buildEventModel({ duplicate: { _id: 'old' } });

    const result = await service.preparePayload(buildPayload(), buildContext(eventModel));

    expect(eventModel.findOne).toHaveBeenCalledWith({
      'payload.objectId': 555,
      'payload.sourceId': 'userId:1',
      'payload.propertyName': 'bodega_seleccionada',
      'payload.propertyValue': 'ALM-0002',
      'payload.occurredAt': 1700000000000,
      $or: [{ isSend: true }, { errorMessage: null }],
    });
    expect(syncSelectedWarehouseStock.execute).not.toHaveBeenCalled();
    expect(result.skip).toBe(true);
    expect(result.meta.reason).toBe('duplicate_event');
    expect(eventModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ isSend: false, errorMessage: 'Duplicate event' })
    );
  });

  it('marks the event as error, notifies and throws when the use case reports an error', async () => {
    const sapError = new Error('SAP exploded');
    const { service, notifyFailure } = buildService({
      useCaseResult: { lineItemId: '555', warning: 'selected_warehouse_stock_failed', error: sapError },
    });
    const eventModel = buildEventModel();
    const context = buildContext(eventModel);

    await expect(
      service.preparePayload(buildPayload({ attemptNumber: 9 }), context)
    ).rejects.toBe(sapError);

    expect(eventModel.updateOne).toHaveBeenCalledWith(
      { _id: 'evt-doc-1' },
      { $set: { isSend: false, errorMessage: 'SAP exploded' } }
    );
    expect(notifyFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantModels: context.tenantModels,
        tenantKey: 'tenant_1',
        token: 'tok',
        dealId: '999',
        error: sapError,
        warehouseCode: 'ALM-0002',
        lineItemId: '555',
        attemptNumber: 9,
      })
    );
  });

  it('still throws the original error when resolving the note inputs fails', async () => {
    const sapError = new Error('SAP exploded');
    const { service, notifyFailure, fetchLineItem } = buildService({
      useCaseResult: { lineItemId: '555', error: sapError },
    });
    fetchLineItem.mockRejectedValue(new Error('hubspot down'));

    await expect(
      service.preparePayload(buildPayload(), buildContext(buildEventModel()))
    ).rejects.toBe(sapError);
    expect(notifyFailure).not.toHaveBeenCalled();
  });

  it('treats a use case skip as a successful skip and marks the event sent', async () => {
    const { service } = buildService({ useCaseResult: { skipped: true, reason: 'not_configured' } });
    const eventModel = buildEventModel();

    const result = await service.preparePayload(buildPayload(), buildContext(eventModel));

    expect(result.skip).toBe(true);
    expect(eventModel.updateOne).toHaveBeenCalledWith(
      { _id: 'evt-doc-1' },
      { $set: { isSend: true, errorMessage: null } }
    );
  });

  describe('line_item.creation', () => {
    const creation = (overrides = {}) => ({
      objectId: 555,
      eventId: 'evt-c1',
      subscriptionType: 'line_item.creation',
      changeSource: 'CRM_UI',
      occurredAt: 1700000000500,
      attemptNumber: 0,
      ...overrides,
    });

    it('runs the use case asking only for a chosen selection and records the event', async () => {
      const { service, syncSelectedWarehouseStock } = buildService();
      const eventModel = buildEventModel();
      const context = buildContext(eventModel);

      const result = await service.preparePayload(creation(), context);

      expect(syncSelectedWarehouseStock.execute).toHaveBeenCalledWith(
        { lineItemId: '555', config: ACTIVE_CONFIG, onlyWhenSelected: true },
        { tenantModels: context.tenantModels, tenant: context.tenant, tenantKey: 'tenant_1' }
      );
      expect(eventModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ payload: creation(), isSend: false, errorMessage: null })
      );
      expect(eventModel.updateOne).toHaveBeenCalledWith(
        { _id: 'evt-doc-1' },
        { $set: { isSend: true, errorMessage: null } }
      );
      expect(result.skip).toBe(true);
      expect(result.meta).toEqual(expect.objectContaining({ handled: true, lineItemId: '555' }));
    });

    it('is not handled (null, no Mongo) when the config is off', async () => {
      const { service, syncSelectedWarehouseStock } = buildService({ config: { isActive: false } });
      const eventModel = buildEventModel();

      const result = await service.preparePayload(creation(), buildContext(eventModel));

      expect(result).toBeNull();
      expect(syncSelectedWarehouseStock.execute).not.toHaveBeenCalled();
      expect(eventModel.findOne).not.toHaveBeenCalled();
      expect(eventModel.create).not.toHaveBeenCalled();
    });

    it('dedupes on object, subscription and occurrence', async () => {
      const { service, syncSelectedWarehouseStock } = buildService();
      const eventModel = buildEventModel({ duplicate: { _id: 'old' } });

      const result = await service.preparePayload(creation(), buildContext(eventModel));

      expect(eventModel.findOne).toHaveBeenCalledWith({
        'payload.objectId': 555,
        'payload.subscriptionType': 'line_item.creation',
        'payload.occurredAt': 1700000000500,
        $or: [{ isSend: true }, { errorMessage: null }],
      });
      expect(syncSelectedWarehouseStock.execute).not.toHaveBeenCalled();
      expect(result.meta.reason).toBe('duplicate_event');
    });

    it('keeps the failure contract: error recorded, note attempted, error thrown', async () => {
      const sapError = new Error('SAP exploded');
      const { service, notifyFailure } = buildService({
        useCaseResult: { lineItemId: '555', error: sapError },
      });
      const eventModel = buildEventModel();

      await expect(
        service.preparePayload(creation({ attemptNumber: 9 }), buildContext(eventModel))
      ).rejects.toBe(sapError);

      expect(eventModel.updateOne).toHaveBeenCalledWith(
        { _id: 'evt-doc-1' },
        { $set: { isSend: false, errorMessage: 'SAP exploded' } }
      );
      expect(notifyFailure).toHaveBeenCalledWith(
        expect.objectContaining({ dealId: '999', lineItemId: '555', attemptNumber: 9 })
      );
    });

    const selection = (overrides = {}) => ({
      outcome: 'found_on_reread', attempts: 2, rereads: 1, waitedMs: 1000, delaysMs: [1000], ...overrides,
    });
    const auditCall = (eventModel) => eventModel.updateOne.mock.calls.find(
      ([, update]) => update.$set?.audit
    );

    it('persists the audit of a selection found on a re-read, keeping the event sent', async () => {
      const { service } = buildService({
        useCaseResult: { written: '7', lineItemId: '555', selection: selection() },
      });
      const eventModel = buildEventModel();

      const result = await service.preparePayload(creation(), buildContext(eventModel));

      expect(eventModel.updateOne).toHaveBeenCalledWith(
        { _id: 'evt-doc-1' },
        { $set: { isSend: true, errorMessage: null } }
      );
      expect(eventModel.updateOne).toHaveBeenCalledWith(
        { _id: 'evt-doc-1' },
        {
          $set: {
            audit: {
              selectedWarehouseStock: {
                trigger: 'creation',
                outcome: 'found_on_reread',
                attempts: 2,
                rereads: 1,
                waitedMs: 1000,
                delaysMs: [1000],
                lineItemId: '555',
                written: '7',
              },
            },
          },
        }
      );
      expect(result.meta).toEqual(expect.objectContaining({ handled: true, lineItemId: '555' }));
      expect(result.meta.stockSkipped).toBeUndefined();
    });

    it('audits a first-read hit with no waiting', async () => {
      const { service } = buildService({
        useCaseResult: {
          written: '7',
          lineItemId: '555',
          selection: selection({ outcome: 'found_on_first_read', attempts: 1, rereads: 0, waitedMs: 0, delaysMs: [] }),
        },
      });
      const eventModel = buildEventModel();

      await service.preparePayload(creation(), buildContext(eventModel));

      expect(auditCall(eventModel)[1].$set.audit.selectedWarehouseStock).toEqual(
        expect.objectContaining({ outcome: 'found_on_first_read', attempts: 1, waitedMs: 0 })
      );
    });

    it('marks the event sent, not failed, when no selection shows up after the re-reads', async () => {
      const { service } = buildService({
        useCaseResult: {
          skipped: true,
          reason: 'no_selection_after_retries',
          lineItemId: '555',
          selection: selection({
            outcome: 'no_selection_after_retries', attempts: 3, rereads: 2, waitedMs: 2500, delaysMs: [1000, 1500],
          }),
        },
      });
      const eventModel = buildEventModel();

      const result = await service.preparePayload(creation(), buildContext(eventModel));

      expect(result.meta.stockSkipped).toBe('no_selection_after_retries');
      expect(eventModel.updateOne).toHaveBeenCalledWith(
        { _id: 'evt-doc-1' },
        { $set: { isSend: true, errorMessage: null } }
      );
      expect(auditCall(eventModel)[1].$set.audit.selectedWarehouseStock).toEqual({
        trigger: 'creation',
        outcome: 'no_selection_after_retries',
        attempts: 3,
        rereads: 2,
        waitedMs: 2500,
        delaysMs: [1000, 1500],
        lineItemId: '555',
        reason: 'no_selection_after_retries',
      });
    });

    it('does not fail the event when the audit write fails', async () => {
      const { service } = buildService({
        useCaseResult: { written: '7', lineItemId: '555', selection: selection() },
      });
      const eventModel = buildEventModel();
      eventModel.updateOne.mockImplementation(async (_filter, update) => {
        if (update.$set.audit) throw new Error('mongo down');
        return {};
      });

      const result = await service.preparePayload(creation(), buildContext(eventModel));

      expect(result.meta).toEqual(expect.objectContaining({ handled: true }));
      expect(eventModel.updateOne).toHaveBeenCalledWith(
        { _id: 'evt-doc-1' },
        { $set: { isSend: true, errorMessage: null } }
      );
    });
  });

  it('writes no audit for a property change event', async () => {
    const { service } = buildService();
    const eventModel = buildEventModel();

    await service.preparePayload(buildPayload(), buildContext(eventModel));

    expect(eventModel.updateOne).toHaveBeenCalledTimes(1);
    expect(
      eventModel.updateOne.mock.calls.some(([, update]) => update.$set?.audit)
    ).toBe(false);
  });
});
