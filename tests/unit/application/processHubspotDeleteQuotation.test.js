import { jest } from '@jest/globals';
import ProcessHubspotDeleteQuotation from '../../../src/application/use-cases/ProcessHubspotDeleteQuotation.js';
import ProcessWebhookDealEventBatch from '../../../src/application/use-cases/ProcessWebhookDealEventBatch.js';
import { buildNotifyWebhookFailure } from '../../../src/infrastructure/hubspot/webhookFailureNotifier.service.js';

const NOW = new Date('2026-12-28T10:00:00.000Z');

function httpError(status, data, message = `Request failed with status code ${status}`) {
  const error = new Error(message);
  error.response = { status, data };
  return error;
}

function build({
  config = { deleteQuotation: { enabled: true } },
  link = {
    _id: 'link-1',
    cardCode: 'C1',
    sapDocEntry: 8808,
    sapDocNum: 8808,
    sapDocumentNumber: 'TD8808',
  },
  deleteQuotation = jest.fn().mockResolvedValue({ deleted: true, alreadyGone: false }),
  inFlight = null,
  sapFlavor = 'S4',
} = {}) {
  const deps = {
    runtimeRepository: {
      resolveRuntimeContext: jest.fn().mockResolvedValue({
        sapFlavor,
        sapConfig: {},
        hubspotCredentials: { _id: 'cred-1' },
        mappings: { dealMappings: [{ sourceField: 'DocNum', targetField: 'num_cot' }] },
      }),
    },
    sapDocumentLinkRepository: {
      findByDeal: jest.fn().mockResolvedValue(link),
      deleteById: jest.fn().mockResolvedValue({}),
    },
    dealQuotationEventRepository: {
      findInFlightQuotationEvent: jest.fn().mockResolvedValue(inFlight),
      releaseCreations: jest.fn().mockResolvedValue({ released: 1 }),
    },
    hubspotWebhookAdapter: { clearQuotationReference: jest.fn().mockResolvedValue({ id: 'D1' }) },
    salesDocumentStrategyFactory: jest.fn(() => ({ salesDocumentAdapter: { deleteQuotation } })),
    salesDocumentConfigRepository: { getSalesDocumentConfig: jest.fn().mockResolvedValue(config) },
    buildWebhookSyncErrorEntry: jest.fn((entry) => entry),
    buildErrorResponseSnapshot: jest.fn((error) => ({ message: error.message })),
    buildWebhookSapAudit: jest.fn(() => ({ sapCalls: [] })),
    logger: { info: jest.fn(), warn: jest.fn() },
    now: () => NOW,
  };

  return { deps, deleteQuotation, useCase: new ProcessHubspotDeleteQuotation(deps) };
}

const event = { _id: 'event-delete', eventType: 'deleteQuotation', payload: { deal: { hs_object_id: 'D1' } } };
const run = (useCase) => useCase.execute({
  event,
  tenantModels: { SapDocumentLink: {}, WebhookEvent: {} },
  tenantId: 't',
  tenantKey: 'k',
  portalId: 'p',
});

function expectNothingTouched(deps) {
  expect(deps.sapDocumentLinkRepository.deleteById).not.toHaveBeenCalled();
  expect(deps.dealQuotationEventRepository.releaseCreations).not.toHaveBeenCalled();
  expect(deps.hubspotWebhookAdapter.clearQuotationReference).not.toHaveBeenCalled();
}

describe('ProcessHubspotDeleteQuotation', () => {
  it('does nothing, and calls no SAP, when the option is off', async () => {
    const { deps, deleteQuotation, useCase } = build({ config: {} });

    await expect(run(useCase)).rejects.toMatchObject({ permanent: true });

    expect(deps.sapDocumentLinkRepository.findByDeal).not.toHaveBeenCalled();
    expect(deleteQuotation).not.toHaveBeenCalled();
    expectNothingTouched(deps);
  });

  it('never runs for a Business One tenant', async () => {
    const { deps, deleteQuotation, useCase } = build({ sapFlavor: 'B1' });

    await expect(run(useCase)).rejects.toMatchObject({ permanent: true });

    expect(deps.salesDocumentConfigRepository.getSalesDocumentConfig).not.toHaveBeenCalled();
    expect(deleteQuotation).not.toHaveBeenCalled();
    expectNothingTouched(deps);
  });

  it('deletes the LINKED quotation, frees the link, releases the creation and clears the deal', async () => {
    const { deps, deleteQuotation, useCase } = build();

    const result = await run(useCase);

    expect(deleteQuotation).toHaveBeenCalledWith({ quotationId: 'TD8808' });
    expect(deps.hubspotWebhookAdapter.clearQuotationReference).toHaveBeenCalledWith(
      expect.objectContaining({
        dealMappings: [{ sourceField: 'DocNum', targetField: 'num_cot' }],
        payload: event.payload,
      })
    );
    expect(deps.dealQuotationEventRepository.releaseCreations).toHaveBeenCalledWith(
      expect.objectContaining({
        dealId: 'D1',
        documentNumber: 'TD8808',
        deletedAt: NOW.toISOString(),
        deleteEventId: 'event-delete',
      })
    );
    expect(deps.sapDocumentLinkRepository.deleteById).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'link-1' })
    );
    expect(result).toMatchObject({
      deleted: true,
      documentNumber: 'TD8808',
      dealNote: '<p>La cotización TD8808 se eliminó en SAP. Para crear otra, vuelve a enviar el negocio.</p>',
    });
    // The link goes LAST: a failure before it leaves the marker that makes a retry finish the job.
    const order = [
      deps.hubspotWebhookAdapter.clearQuotationReference,
      deps.dealQuotationEventRepository.releaseCreations,
      deps.sapDocumentLinkRepository.deleteById,
    ].map((fn) => fn.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('falls back to the numeric DocEntry for a link created before sapDocumentNumber existed', async () => {
    const { deleteQuotation, useCase } = build({
      link: { _id: 'link-1', cardCode: 'C1', sapDocEntry: 8808, sapDocNum: 8808 },
    });

    await run(useCase);

    expect(deleteQuotation).toHaveBeenCalledWith({ quotationId: '8808' });
  });

  it('treats "already gone" like a success, with the audit trail of the number and the date', async () => {
    const { deps, useCase } = build({
      deleteQuotation: jest.fn().mockResolvedValue({ deleted: false, alreadyGone: true }),
    });

    const result = await run(useCase);

    expect(result).toMatchObject({ deleted: true, alreadyGone: true, documentNumber: 'TD8808' });
    expect(deps.sapDocumentLinkRepository.deleteById).toHaveBeenCalled();
    expect(deps.dealQuotationEventRepository.releaseCreations).toHaveBeenCalled();
    const trail = deps.buildWebhookSapAudit.mock.calls[0][0];
    expect(trail.response_SAP.quotation).toEqual({
      deleted: false,
      alreadyGone: true,
      documentNumber: 'TD8808',
      deletedAt: NOW.toISOString(),
    });
  });

  it('finishes with the "no quotation" note, and no SAP call, when the deal has no link', async () => {
    const { deps, deleteQuotation, useCase } = build({ link: null });

    const result = await run(useCase);

    expect(result).toMatchObject({
      deleted: false,
      dealNote: '<p>Este negocio no tiene una cotización creada en SAP, no hay nada que eliminar.</p>',
    });
    expect(deleteQuotation).not.toHaveBeenCalled();
    expectNothingTouched(deps);
  });

  it('does not overlap with a create/update of the same deal that is still running', async () => {
    const { deps, deleteQuotation, useCase } = build({
      inFlight: { _id: 'older', eventType: 'createQuotation', status: 'inprocess' },
    });

    await expect(run(useCase)).rejects.toMatchObject({
      failureNote: expect.stringContaining('se está creando o actualizando'),
    });

    expect(deps.dealQuotationEventRepository.findInFlightQuotationEvent).toHaveBeenCalledWith(
      expect.objectContaining({ dealId: 'D1', excludeEventId: 'event-delete' })
    );
    // Retryable (not permanent): the batch keeps the event waiting until the other one finishes.
    await expect(run(useCase)).rejects.not.toHaveProperty('permanent', true);
    expect(deleteQuotation).not.toHaveBeenCalled();
    expectNothingTouched(deps);
  });

  describe('SAP failures leave the link and the deal untouched', () => {
    it('a rejection (4xx) is permanent and carries SAP\'s own message in the note', async () => {
      const { deps, useCase } = build({
        deleteQuotation: jest.fn().mockRejectedValue(
          httpError(400, { error: { code: 'X/1', message: { lang: 'es', value: 'No se puede <borrar>' } } })
        ),
      });

      await expect(run(useCase)).rejects.toMatchObject({
        permanent: true,
        revertStage: false,
        failureNote: '<p>SAP no permitió eliminar la cotización TD8808. La cotización sigue activa en SAP.</p>'
          + '<p>Mensaje de SAP: No se puede &lt;borrar&gt;</p>',
      });
      expectNothingTouched(deps);
    });

    it('a 404 that is not the quotation entity is a failure, not "gone"', async () => {
      // The adapter resolves "gone" only for an OData 404; any other 404 rejects and arrives here.
      const { deps, useCase } = build({
        deleteQuotation: jest.fn().mockRejectedValue(httpError(404, '<html>ICF service not found</html>')),
      });

      await expect(run(useCase)).rejects.toMatchObject({ permanent: true });
      expectNothingTouched(deps);
    });

    it.each([
      ['a timeout', Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' })],
      ['a 503', httpError(503, '<html>down</html>')],
      ['a refused connection', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
    ])('%s is retryable and words the outage note', async (_name, error) => {
      const { deps, useCase } = build({ deleteQuotation: jest.fn().mockRejectedValue(error) });

      await expect(run(useCase)).rejects.toMatchObject({
        failureNote: '<p>SAP no respondió. La cotización sigue activa en SAP. Intenta eliminarla más tarde.</p>',
      });
      await expect(run(useCase)).rejects.not.toHaveProperty('permanent', true);
      expectNothingTouched(deps);
    });

    it('an ETag conflict (412) is a retryable failure that is never forced', async () => {
      const { deps, deleteQuotation, useCase } = build({
        deleteQuotation: jest.fn().mockRejectedValue(httpError(412, {})),
      });

      await expect(run(useCase)).rejects.toMatchObject({
        failureNote: expect.stringContaining('se modificó en SAP'),
      });
      await expect(run(useCase)).rejects.not.toHaveProperty('permanent', true);
      expect(deleteQuotation).toHaveBeenCalledWith({ quotationId: 'TD8808' });
      expectNothingTouched(deps);
    });
  });

  it('a HubSpot failure after SAP deleted keeps the link, so a retry can finish', async () => {
    const { deps, useCase } = build();
    deps.hubspotWebhookAdapter.clearQuotationReference.mockRejectedValue(new Error('hubspot down'));

    await expect(run(useCase)).rejects.toThrow('hubspot down');

    expect(deps.sapDocumentLinkRepository.deleteById).not.toHaveBeenCalled();
    expect(deps.dealQuotationEventRepository.releaseCreations).not.toHaveBeenCalled();
  });
});

// The same use case run through the REAL batch and the REAL notifier, to prove the notes: one per
// final outcome, none on intermediate retries, none duplicated by a retry.
describe('deleteQuotation notes through the batch', () => {
  function buildBatch({ useCase, maxRetries = 3, requireMessageHS = true }) {
    const hubspotClient = {
      createNote: jest.fn().mockResolvedValue({ id: 'note-1' }),
      associateObjectsDefault: jest.fn().mockResolvedValue({}),
      updateDeal: jest.fn().mockResolvedValue({}),
    };
    const notifyWebhookFailure = buildNotifyWebhookFailure({
      hubspotClient,
      hubspotWebhookAdapter: { resolveAccessTokenForPortal: jest.fn().mockResolvedValue({ token: 't' }) },
      getWebhookFailureNotificationConfig: jest.fn().mockResolvedValue({
        requireMessageHS,
        requiereReturnStage: true,
        stageToReturned: 'returned-stage',
        sellerFailureNotes: true,
      }),
      resolveEventPayload: (e) => ({ deal: e?.payload?.deal ?? null }),
      logger: { warn: jest.fn(), error: jest.fn() },
    });
    const publishIntegrationStatus = jest.fn();
    const repository = {
      claimWaiting: jest.fn(),
      markCompleted: jest.fn(),
      markFailed: jest.fn(),
    };
    const batch = new ProcessWebhookDealEventBatch({
      webhookEventRepository: repository,
      processWebhookDealEvent: (input) => useCase.execute(input),
      logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
      maxRetries,
      buildWebhookSyncErrorEntry: (entry) => entry,
      buildErrorResponseSnapshot: (error) => ({ message: error.message }),
      notifyWebhookFailure,
      publishIntegrationStatus,
    });

    return { batch, hubspotClient, repository, publishIntegrationStatus };
  }

  const runBatch = (batch, repository, claimed) => {
    repository.claimWaiting.mockResolvedValueOnce([claimed]);
    return batch.execute({ tenantModels: { SapDocumentLink: {}, WebhookEvent: {} }, portalId: 'p' });
  };

  it('writes the success note once, without moving the stage or publishing the integration status', async () => {
    const { useCase } = build();
    const { batch, hubspotClient, repository, publishIntegrationStatus } = buildBatch({ useCase });

    await runBatch(batch, repository, { ...event, retries: 0 });

    expect(hubspotClient.createNote).toHaveBeenCalledTimes(1);
    expect(hubspotClient.createNote).toHaveBeenCalledWith('t', {
      body: '<p>La cotización TD8808 se eliminó en SAP. Para crear otra, vuelve a enviar el negocio.</p>',
    });
    expect(hubspotClient.updateDeal).not.toHaveBeenCalled();
    expect(publishIntegrationStatus).not.toHaveBeenCalled();
  });

  it('writes the "no quotation" note once and completes without retrying', async () => {
    const { useCase } = build({ link: null });
    const { batch, hubspotClient, repository } = buildBatch({ useCase });

    const summary = await runBatch(batch, repository, { ...event, retries: 0 });

    expect(summary).toMatchObject({ completed: 1, retried: 0, errored: 0 });
    expect(hubspotClient.createNote).toHaveBeenCalledTimes(1);
    expect(hubspotClient.createNote.mock.calls[0][1].body).toContain('no hay nada que eliminar');
  });

  it('writes no note on retried outages and ONE outage note once the retries are exhausted', async () => {
    const outage = Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
    const { useCase } = build({ deleteQuotation: jest.fn().mockRejectedValue(outage) });
    const { batch, hubspotClient, repository } = buildBatch({ useCase, maxRetries: 3 });

    for (const retries of [0, 1]) {
      // eslint-disable-next-line no-await-in-loop
      const summary = await runBatch(batch, repository, { ...event, retries });
      expect(summary.retried).toBe(1);
      expect(hubspotClient.createNote).not.toHaveBeenCalled();
    }

    const last = await runBatch(batch, repository, { ...event, retries: 2 });

    expect(last.errored).toBe(1);
    expect(repository.markFailed).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ status: 'errored' })
    );
    expect(hubspotClient.createNote).toHaveBeenCalledTimes(1);
    expect(hubspotClient.createNote).toHaveBeenCalledWith('t', {
      body: '<p>SAP no respondió. La cotización sigue activa en SAP. Intenta eliminarla más tarde.</p>',
    });
    // The seller note and the stage revert of the creation flow do not apply here.
    expect(hubspotClient.updateDeal).not.toHaveBeenCalled();
  });

  it('writes the rejection note once, at the first attempt, with no retry', async () => {
    const { useCase } = build({
      deleteQuotation: jest.fn().mockRejectedValue(
        httpError(400, { error: { code: 'X/1', message: { lang: 'es', value: 'Documento con seguimiento' } } })
      ),
    });
    const { batch, hubspotClient, repository } = buildBatch({ useCase });

    const summary = await runBatch(batch, repository, { ...event, retries: 0 });

    expect(summary).toMatchObject({ errored: 1, retried: 0 });
    expect(hubspotClient.createNote).toHaveBeenCalledTimes(1);
    expect(hubspotClient.createNote.mock.calls[0][1].body).toContain('Mensaje de SAP: Documento con seguimiento');
  });

  it('writes no note at all when the tenant has requireMessageHS off', async () => {
    const { useCase } = build();
    const { batch, hubspotClient, repository } = buildBatch({ useCase, requireMessageHS: false });

    await runBatch(batch, repository, { ...event, retries: 0 });

    expect(hubspotClient.createNote).not.toHaveBeenCalled();
  });
});
