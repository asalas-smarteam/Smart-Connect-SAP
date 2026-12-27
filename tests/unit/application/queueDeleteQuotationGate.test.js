import { jest } from '@jest/globals';
import QueueHubspotWebhookEvent from '../../../src/application/use-cases/QueueHubspotWebhookEvent.js';
import { S4SalesDocumentConfigRepository } from '../../../src/infrastructure/config/S4SalesDocumentConfigRepository.js';
import { buildProcessHubspotDeleteQuotationUseCase } from '../../../src/composition/webhook-processing.composition.js';

const payload = { portalId: '123', deal: { hs_object_id: 'D1' } };

function build({ enabled }) {
  const deps = {
    activeTenantResolver: {
      resolve: jest.fn().mockResolvedValue({
        client: { _id: 'c1', tenantKey: 'tenant-key', hubspot: { portalId: '123' } },
      }),
    },
    webhookEventRepository: {
      queueWebhookEvent: jest.fn().mockResolvedValue({ duplicated: false, eventId: 'e1' }),
    },
    webhookQueue: { addManualJob: jest.fn().mockResolvedValue({}) },
    logger: { info: jest.fn(), warn: jest.fn() },
    eventType: 'deleteQuotation',
    isEventEnabled: jest.fn().mockResolvedValue(enabled),
  };

  return { deps, useCase: new QueueHubspotWebhookEvent(deps) };
}

describe('QueueHubspotWebhookEvent with an opt-in event type', () => {
  it('rejects the event as not found, storing and enqueuing nothing, when the option is off', async () => {
    const { deps, useCase } = build({ enabled: false });

    await expect(useCase.execute({ payload, tenantId: 't1' })).rejects.toMatchObject({
      statusCode: 404,
      code: 'WEBHOOK_EVENT_NOT_ENABLED',
    });

    expect(deps.isEventEnabled).toHaveBeenCalledWith({ tenantKey: 'tenant-key' });
    expect(deps.webhookEventRepository.queueWebhookEvent).not.toHaveBeenCalled();
    expect(deps.webhookQueue.addManualJob).not.toHaveBeenCalled();
  });

  it('queues the event when the option is on', async () => {
    const { deps, useCase } = build({ enabled: true });

    await expect(useCase.execute({ payload, tenantId: 't1' })).resolves.toEqual({
      duplicated: false,
      message: 'Event queued',
    });

    expect(deps.webhookEventRepository.queueWebhookEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'deleteQuotation' })
    );
  });

  it('does not gate an event type without a switch', async () => {
    const { deps } = build({ enabled: false });
    const useCase = new QueueHubspotWebhookEvent({ ...deps, isEventEnabled: null, eventType: 'updateQuotation' });

    await expect(useCase.execute({ payload, tenantId: 't1' })).resolves.toMatchObject({ duplicated: false });
  });
});

describe('s4SalesDocument.deleteQuotation config', () => {
  const read = async (value) => new S4SalesDocumentConfigRepository().getSalesDocumentConfig({
    tenantModels: { Configuration: { findOne: () => ({ lean: async () => ({ value }) }) } },
  });

  it('is absent by default and for anything but a literal true', async () => {
    expect((await read({ quotationType: 'X' })).deleteQuotation).toBeUndefined();
    expect((await read({ deleteQuotation: { enabled: 'true' } })).deleteQuotation).toBeUndefined();
    expect((await read({ deleteQuotation: { enabled: false } })).deleteQuotation).toBeUndefined();
    expect((await new S4SalesDocumentConfigRepository().getSalesDocumentConfig({})).deleteQuotation)
      .toBeUndefined();
  });

  it('is enabled by a literal true', async () => {
    expect((await read({ deleteQuotation: { enabled: true } })).deleteQuotation).toEqual({ enabled: true });
  });
});

describe('composition wiring of the delete use case', () => {
  it('injects the real S/4 strategy, the config reader and the repositories', () => {
    const useCase = buildProcessHubspotDeleteQuotationUseCase();

    expect(() => useCase.salesDocumentStrategyFactory({
      sapFlavor: 'B1',
      sapConfig: {},
      sapCallRecorder: useCase.createSapCallRecorder(),
      deps: { quotationAdapter: { createQuotation: () => {} } },
    })).not.toThrow();
    expect(typeof useCase.salesDocumentConfigRepository.getSalesDocumentConfig).toBe('function');
    expect(typeof useCase.dealQuotationEventRepository.releaseCreations).toBe('function');
    expect(typeof useCase.sapDocumentLinkRepository.deleteById).toBe('function');
    expect(typeof useCase.hubspotWebhookAdapter.clearQuotationReference).toBe('function');
  });
});
