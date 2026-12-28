import { jest } from '@jest/globals';
import { buildNotifyCreditLimitNotice } from '../../../src/infrastructure/hubspot/creditLimitNoticeNotifier.service.js';

function build({ requireMessageHS = true, createNote, associate } = {}) {
  const hubspotClient = {
    createNote: createNote ?? jest.fn().mockResolvedValue({ id: 'note-1' }),
    associateObjectsDefault: associate ?? jest.fn().mockResolvedValue({}),
  };
  const logger = { warn: jest.fn(), error: jest.fn() };
  const notify = buildNotifyCreditLimitNotice({
    hubspotClient,
    getWebhookFailureNotificationConfig: jest.fn().mockResolvedValue({ requireMessageHS }),
    logger,
  });

  return { hubspotClient, logger, notify };
}

const ARGS = { tenantModels: {}, tenantKey: 'tenant-a', token: 'tok', dealId: 'd1', body: '<p>hi</p>' };

describe('buildNotifyCreditLimitNotice', () => {
  it('creates the note and associates it to the deal', async () => {
    const { hubspotClient, notify } = build();

    await expect(notify(ARGS)).resolves.toEqual({ written: true, reason: null });

    expect(hubspotClient.createNote).toHaveBeenCalledWith('tok', { body: '<p>hi</p>' });
    expect(hubspotClient.associateObjectsDefault).toHaveBeenCalledWith('tok', 'note', 'note-1', 'deal', 'd1');
  });

  it('writes nothing when the tenant has requireMessageHS off', async () => {
    const { hubspotClient, notify } = build({ requireMessageHS: false });

    await expect(notify(ARGS)).resolves.toEqual({ written: false, reason: 'notes_disabled' });
    expect(hubspotClient.createNote).not.toHaveBeenCalled();
  });

  it.each([['token', { token: null }], ['dealId', { dealId: '' }], ['body', { body: '' }]])(
    'writes nothing without a %s',
    async (_name, override) => {
      const { hubspotClient, notify } = build();

      await expect(notify({ ...ARGS, ...override })).resolves.toEqual({ written: false, reason: 'missing_input' });
      expect(hubspotClient.createNote).not.toHaveBeenCalled();
    }
  );

  it('never throws: a HubSpot failure is logged and reported', async () => {
    const { logger, notify } = build({ createNote: jest.fn().mockRejectedValue(new Error('hubspot down')) });

    await expect(notify(ARGS)).resolves.toEqual({ written: false, reason: 'error', error: 'hubspot down' });
    expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ dealId: 'd1', error: 'hubspot down' }));
  });

  it('reports a failed association as not written', async () => {
    const { notify } = build({ associate: jest.fn().mockRejectedValue(new Error('assoc')) });

    await expect(notify(ARGS)).resolves.toMatchObject({ written: false, reason: 'error' });
  });
});
