import { jest } from '@jest/globals';
import { buildNotifyWebhookFailure } from '../../../src/infrastructure/hubspot/webhookFailureNotifier.service.js';

function buildDeps(overrides = {}) {
  return {
    hubspotClient: {
      createNote: jest.fn().mockResolvedValue({ id: 'note-1' }),
      associateObjectsDefault: jest.fn().mockResolvedValue({}),
      updateDeal: jest.fn().mockResolvedValue({}),
    },
    hubspotWebhookAdapter: {
      resolveAccessTokenForPortal: jest.fn().mockResolvedValue({ token: 'token-1' }),
    },
    getWebhookFailureNotificationConfig: jest.fn().mockResolvedValue({
      requireMessageHS: true,
      requiereReturnStage: false,
      stageToReturned: null,
    }),
    resolveEventPayload: jest.fn((event) => ({ deal: event?.payload?.deal || null })),
    logger: { warn: jest.fn(), error: jest.fn() },
    ...overrides,
  };
}

describe('notifyWebhookFailure', () => {
  const event = { _id: 'event-1', payload: { deal: { hs_object_id: 'deal-1' } } };

  it('does nothing when requireMessageHS is false', async () => {
    const deps = buildDeps({
      getWebhookFailureNotificationConfig: jest.fn().mockResolvedValue({
        requireMessageHS: false,
        requiereReturnStage: false,
        stageToReturned: null,
      }),
    });
    const notifyWebhookFailure = buildNotifyWebhookFailure(deps);

    await notifyWebhookFailure({ event, lastError: 'boom', tenantModels: {}, portalId: 'p1' });

    expect(deps.hubspotClient.createNote).not.toHaveBeenCalled();
    expect(deps.hubspotWebhookAdapter.resolveAccessTokenForPortal).not.toHaveBeenCalled();
  });

  it('creates and associates a note with the deal when enabled', async () => {
    const deps = buildDeps();
    const notifyWebhookFailure = buildNotifyWebhookFailure(deps);

    await notifyWebhookFailure({ event, lastError: 'ItemCode is required', tenantModels: {}, portalId: 'p1' });

    expect(deps.hubspotClient.createNote).toHaveBeenCalledWith('token-1', { body: 'ItemCode is required' });
    expect(deps.hubspotClient.associateObjectsDefault).toHaveBeenCalledWith('token-1', 'note', 'note-1', 'deal', 'deal-1');
    expect(deps.hubspotClient.updateDeal).not.toHaveBeenCalled();
  });

  describe('sellerFailureNotes', () => {
    function failure() {
      const error = new Error('Para DO no se ha definido la región AM');
      error.response = { status: 400, data: { error: { message: { value: error.message } } } };
      error.sellerNoteContext = { sapOrigin: true, customer: { state: 'notCreated' }, zeroPricedMaterials: [] };
      return error;
    }

    const onConfig = () => jest.fn().mockResolvedValue({
      requireMessageHS: true, requiereReturnStage: false, stageToReturned: null, sellerFailureNotes: true,
    });

    it('off: the note body is the raw text even when the error carries context', async () => {
      const deps = buildDeps();
      const notifyWebhookFailure = buildNotifyWebhookFailure(deps);

      await notifyWebhookFailure({ event, lastError: 'raw text', error: failure(), tenantModels: {}, portalId: 'p1' });

      expect(deps.hubspotClient.createNote).toHaveBeenCalledWith('token-1', { body: 'raw text' });
    });

    it('on: the note is the seller version', async () => {
      const deps = buildDeps({ getWebhookFailureNotificationConfig: onConfig() });
      const notifyWebhookFailure = buildNotifyWebhookFailure(deps);

      const error = failure();
      await notifyWebhookFailure({ event, lastError: error.message, error, tenantModels: {}, portalId: 'p1' });

      const { body } = deps.hubspotClient.createNote.mock.calls[0][1];
      expect(body).toContain('La región "AM" no existe en SAP para el país DO.');
    });

    it('on: a failure without context keeps the raw text', async () => {
      const deps = buildDeps({ getWebhookFailureNotificationConfig: onConfig() });
      const notifyWebhookFailure = buildNotifyWebhookFailure(deps);

      await notifyWebhookFailure({ event, lastError: 'raw text', error: new Error('x'), tenantModels: {}, portalId: 'p1' });

      expect(deps.hubspotClient.createNote).toHaveBeenCalledWith('token-1', { body: 'raw text' });
    });
  });

  it('also reverts the dealstage when requiereReturnStage and stageToReturned are set', async () => {
    const deps = buildDeps({
      getWebhookFailureNotificationConfig: jest.fn().mockResolvedValue({
        requireMessageHS: true,
        requiereReturnStage: true,
        stageToReturned: 'stage-99',
      }),
    });
    const notifyWebhookFailure = buildNotifyWebhookFailure(deps);

    await notifyWebhookFailure({ event, lastError: 'boom', tenantModels: {}, portalId: 'p1' });

    expect(deps.hubspotClient.updateDeal).toHaveBeenCalledWith('token-1', 'deal-1', {
      properties: { dealstage: 'stage-99' },
    });
  });

  it('does not revert the dealstage when requiereReturnStage is true but stageToReturned is missing', async () => {
    const deps = buildDeps({
      getWebhookFailureNotificationConfig: jest.fn().mockResolvedValue({
        requireMessageHS: true,
        requiereReturnStage: true,
        stageToReturned: null,
      }),
    });
    const notifyWebhookFailure = buildNotifyWebhookFailure(deps);

    await notifyWebhookFailure({ event, lastError: 'boom', tenantModels: {}, portalId: 'p1' });

    expect(deps.hubspotClient.updateDeal).not.toHaveBeenCalled();
  });

  it('skips without throwing when the event has no dealId', async () => {
    const deps = buildDeps({
      resolveEventPayload: jest.fn(() => ({ deal: null })),
    });
    const notifyWebhookFailure = buildNotifyWebhookFailure(deps);

    await expect(
      notifyWebhookFailure({ event: { _id: 'event-2', payload: {} }, lastError: 'boom', tenantModels: {} })
    ).resolves.toBeUndefined();

    expect(deps.logger.warn).toHaveBeenCalled();
    expect(deps.hubspotClient.createNote).not.toHaveBeenCalled();
  });

  it('skips without throwing when no HubSpot credentials are found', async () => {
    const deps = buildDeps({
      hubspotWebhookAdapter: { resolveAccessTokenForPortal: jest.fn().mockResolvedValue(null) },
    });
    const notifyWebhookFailure = buildNotifyWebhookFailure(deps);

    await expect(
      notifyWebhookFailure({ event, lastError: 'boom', tenantModels: {} })
    ).resolves.toBeUndefined();

    expect(deps.logger.warn).toHaveBeenCalled();
    expect(deps.hubspotClient.createNote).not.toHaveBeenCalled();
  });

  it('logs and swallows errors instead of throwing', async () => {
    const deps = buildDeps({
      hubspotClient: {
        createNote: jest.fn().mockRejectedValue(new Error('HubSpot down')),
        associateObjectsDefault: jest.fn(),
        updateDeal: jest.fn(),
      },
    });
    const notifyWebhookFailure = buildNotifyWebhookFailure(deps);

    await expect(
      notifyWebhookFailure({ event, lastError: 'boom', tenantModels: {} })
    ).resolves.toBeUndefined();

    expect(deps.logger.error).toHaveBeenCalled();
  });
});

// El aviso de fallo PARCIAL (documento creado, ContactEmployee rechazado) reusa este
// notificador, pero nunca debe mover la etapa del deal: el documento ya existe en SAP.
describe('notifyWebhookFailure con revertStage: false', () => {
  it('deja la nota pero no toca el dealstage', async () => {
    const deps = buildDeps({
      getWebhookFailureNotificationConfig: jest.fn().mockResolvedValue({
        requireMessageHS: true,
        requiereReturnStage: true,
        stageToReturned: 'stage-99',
      }),
    });
    const notifyWebhookFailure = buildNotifyWebhookFailure(deps);

    await notifyWebhookFailure({
      event: { _id: 'event-1', payload: { deal: { hs_object_id: 'deal-1' } } },
      lastError: 'El documento se creo en SAP (DocNum 1074112), pero 1 contacto no se creo',
      tenantModels: {},
      portalId: 'p1',
      revertStage: false,
    });

    expect(deps.hubspotClient.createNote).toHaveBeenCalledTimes(1);
    expect(deps.hubspotClient.associateObjectsDefault).toHaveBeenCalledTimes(1);
    expect(deps.hubspotClient.updateDeal).not.toHaveBeenCalled();
  });
});
