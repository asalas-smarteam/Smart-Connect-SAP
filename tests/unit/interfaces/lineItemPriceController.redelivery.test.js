import { jest } from '@jest/globals';
import { createLineItemPriceController } from '../../../src/interfaces/http/controllers/lineItemPrice.controller.js';

async function run(error) {
  const markAsError = jest.fn();
  const finish = jest.fn();
  const controller = createLineItemPriceController({
    tenantModelsResolver: { resolve: () => ({ LineItemPriceWebhookEvent: {} }) },
    webhookPayload: {
      preparePayload: jest.fn(async () => ({ skip: false, payload: { lineItems: [{}] }, executionId: 'e1' })),
      markAsSent: jest.fn(),
      markAsError,
    },
    syncLogGateway: {
      start: jest.fn(async () => ({})), finish,
      buildErrorResponseSnapshot: () => ({}), buildWebhookSyncErrorEntry: (entry) => entry,
    },
    syncLineItemPrices: { execute: jest.fn(async () => { throw error; }) },
  });
  const reply = { code: jest.fn().mockReturnThis(), send: jest.fn((body) => body) };
  await controller.syncPrices({ body: [{}] }, reply);
  return { reply, markAsError, finish };
}

describe('lineItemPrice.controller redelivery', () => {
  it('answers 200 to a final outcome and still records the failure', async () => {
    const { reply, markAsError, finish } = await run(
      Object.assign(new Error('No price'), { skipRedelivery: true })
    );

    expect(reply.code).toHaveBeenCalledWith(200);
    expect(reply.send).toHaveBeenCalledWith({ ok: false, message: 'No price', meta: { redelivery: false } });
    expect(markAsError).toHaveBeenCalledTimes(1);
    expect(finish.mock.calls[0][1].status).toBe('errored');
  });

  it('keeps answering 500 to a technical failure, so HubSpot redelivers it', async () => {
    const { reply } = await run(new Error('SAP timeout'));
    expect(reply.code).toHaveBeenCalledWith(500);
  });
});
