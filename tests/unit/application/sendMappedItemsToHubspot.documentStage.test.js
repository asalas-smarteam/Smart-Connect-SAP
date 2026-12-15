import { jest } from '@jest/globals';
import SendMappedItemsToHubspot from '../../../src/application/use-cases/SendMappedItemsToHubspot.js';

function build({ handlers, documentStageGate } = {}) {
  return new SendMappedItemsToHubspot({
    tokenProvider: { getAccessToken: jest.fn().mockResolvedValue('token-1') },
    productBatchClient: {},
    associationRegistry: {},
    associationHandler: {},
    sapHubspotIdUpdater: {},
    validationFailureWriter: { write: jest.fn() },
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    handlers,
    ...(documentStageGate ? { documentStageGate } : {}),
  });
}

const run = (useCase, objectType) =>
  useCase.execute({
    mappedItems: [{ rawSapData: { DocNum: 1 }, properties: {} }],
    clientConfig: { hubspotCredentialId: 'cred-1', objectType },
    objectType,
    tenantModels: { marker: true },
    credentials: { _id: 'cred-1' },
  });

const handlerReturning = (status = 'updated') => ({ process: jest.fn().mockResolvedValue({ status }) });

describe('SendMappedItemsToHubspot document stage dispatch', () => {
  it.each(['delivery', 'creditNote', 'purchaseRequest'])(
    '%s always goes to the document stage handler',
    async (objectType) => {
      const documentStage = handlerReturning();
      const invoice = handlerReturning();
      const documentStageGate = jest.fn().mockResolvedValue(false);

      const result = await run(build({ handlers: { invoice, documentStage }, documentStageGate }), objectType);

      expect(documentStage.process).toHaveBeenCalledTimes(1);
      expect(invoice.process).not.toHaveBeenCalled();
      expect(documentStageGate).not.toHaveBeenCalled();
      expect(result).toEqual(expect.objectContaining({ ok: true, sent: 1, updated: 1 }));
    }
  );

  it('invoice goes to the document stage handler when the tenant opted in', async () => {
    const documentStage = handlerReturning();
    const invoice = handlerReturning();
    const documentStageGate = jest.fn().mockResolvedValue(true);

    await run(build({ handlers: { invoice, documentStage }, documentStageGate }), 'invoice');

    expect(documentStageGate).toHaveBeenCalledWith({ tenantModels: { marker: true } });
    expect(documentStage.process).toHaveBeenCalledTimes(1);
    expect(documentStage.process).toHaveBeenCalledWith(
      expect.objectContaining({ token: 'token-1', tenantModels: { marker: true } })
    );
    expect(invoice.process).not.toHaveBeenCalled();
  });

  it('invoice keeps the legacy handler when the tenant has no documentStageSync', async () => {
    const documentStage = handlerReturning();
    const invoice = handlerReturning();
    const documentStageGate = jest.fn().mockResolvedValue(false);

    await run(build({ handlers: { invoice, documentStage }, documentStageGate }), 'invoice');

    expect(invoice.process).toHaveBeenCalledTimes(1);
    expect(documentStage.process).not.toHaveBeenCalled();
  });

  it('invoice keeps the legacy handler when no gate is injected', async () => {
    const documentStage = handlerReturning();
    const invoice = handlerReturning();

    await run(build({ handlers: { invoice, documentStage } }), 'invoice');

    expect(invoice.process).toHaveBeenCalledTimes(1);
    expect(documentStage.process).not.toHaveBeenCalled();
  });

  it('invoice keeps the legacy handler when no document stage handler is registered', async () => {
    const invoice = handlerReturning();
    const documentStageGate = jest.fn().mockResolvedValue(true);

    await run(build({ handlers: { invoice }, documentStageGate }), 'invoice');

    expect(invoice.process).toHaveBeenCalledTimes(1);
  });

  it('delivery without a document stage handler is still unsupported', async () => {
    await expect(run(build({ handlers: { invoice: handlerReturning() } }), 'delivery')).rejects.toThrow(
      'Unsupported object type: delivery'
    );
  });
});
