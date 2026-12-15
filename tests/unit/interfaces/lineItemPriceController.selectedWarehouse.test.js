import { jest } from '@jest/globals';
import { createLineItemPriceController } from '../../../src/interfaces/http/controllers/lineItemPrice.controller.js';
import { LineItemPriceWebhookPayloadAdapter } from '../../../src/infrastructure/webhook/LineItemPriceWebhookPayloadAdapter.js';
import { SelectedWarehouseStockWebhookService } from '../../../src/infrastructure/webhook/selectedWarehouseStockWebhook.service.js';

const CONFIG = {
  isActive: true,
  selectedWarehouseProperty: 'bodega_seleccionada',
  stockProperty: 'stock',
};

function buildHarness({ useCaseResult }) {
  const eventModel = {
    findOne: jest.fn().mockReturnValue({ select: () => ({ lean: () => Promise.resolve(null) }) }),
    create: jest.fn().mockResolvedValue({ _id: 'evt-1' }),
    updateOne: jest.fn().mockResolvedValue({}),
  };
  const tenantModels = { LineItemPriceWebhookEvent: eventModel };
  const service = new SelectedWarehouseStockWebhookService({
    configRepository: { getConfig: jest.fn().mockResolvedValue(CONFIG) },
    syncSelectedWarehouseStock: { execute: jest.fn().mockResolvedValue(useCaseResult) },
    log: { warn: jest.fn() },
  });
  const adapter = new LineItemPriceWebhookPayloadAdapter({
    strategyConfigRepository: {
      getLineItemPriceStrategyConfig: jest.fn().mockResolvedValue({ strategy: 'x' }),
    },
    strategyFactory: {
      getStrategy: () => ({
        preparePayload: async () => ({ skip: true, meta: { reason: 'unsupported_event' } }),
      }),
    },
    selectedWarehouseStockService: service,
  });
  const syncLogGateway = {
    start: jest.fn().mockResolvedValue({ id: 'log-1' }),
    finish: jest.fn().mockResolvedValue(undefined),
    buildWebhookSyncErrorEntry: jest.fn().mockReturnValue({ entry: true }),
    buildErrorResponseSnapshot: jest.fn().mockReturnValue({}),
  };
  const controller = createLineItemPriceController({
    tenantModelsResolver: { resolve: () => tenantModels },
    webhookPayload: adapter,
    syncLogGateway,
    syncLineItemPrices: { execute: jest.fn() },
  });
  const reply = { code: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() };
  const req = {
    tenant: {},
    tenantKey: 't1',
    log: { error: jest.fn() },
    body: [
      {
        objectId: 555,
        subscriptionType: 'line_item.propertyChange',
        propertyName: 'bodega_seleccionada',
        propertyValue: 'ALM-0002',
        changeSource: 'CRM_UI',
        occurredAt: 1,
      },
    ],
  };

  return { controller, reply, req, syncLogGateway, eventModel };
}

describe('lineItemPrice controller with the selected warehouse flow', () => {
  it('answers an error, closes the SyncLog as errored and keeps the event marked as error on a stock failure', async () => {
    const { controller, reply, req, syncLogGateway, eventModel } = buildHarness({
      useCaseResult: { lineItemId: '555', error: new Error('SAP exploded') },
    });

    await controller.syncPrices(req, reply);

    expect(reply.code).toHaveBeenCalledWith(500);
    expect(reply.send).toHaveBeenCalledWith({ ok: false, message: 'SAP exploded' });
    expect(syncLogGateway.finish).toHaveBeenCalledWith(
      { id: 'log-1' },
      expect.objectContaining({ status: 'errored' })
    );
    expect(eventModel.updateOne).toHaveBeenCalledWith(
      { _id: 'evt-1' },
      { $set: { isSend: false, errorMessage: 'SAP exploded' } }
    );
  });

  it('answers a successful skip response and completes the SyncLog when the stock is written', async () => {
    const { controller, reply, req, syncLogGateway } = buildHarness({
      useCaseResult: { written: '7', lineItemId: '555' },
    });

    await controller.syncPrices(req, reply);

    expect(reply.code).not.toHaveBeenCalled();
    expect(reply.send).toHaveBeenCalledWith(
      expect.objectContaining({ ok: true, meta: expect.objectContaining({ handled: true }) })
    );
    expect(syncLogGateway.finish).toHaveBeenCalledWith(
      { id: 'log-1' },
      expect.objectContaining({ status: 'completed' })
    );
  });
});
