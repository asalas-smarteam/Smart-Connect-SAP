import { jest } from '@jest/globals';
import {
  buildNotifySelectedWarehouseStockFailure,
  isLastAttempt,
  SELECTED_WAREHOUSE_STOCK_MAX_ATTEMPTS,
} from '../../../src/infrastructure/hubspot/selectedWarehouseStockFailureNotifier.service.js';

const LAST = SELECTED_WAREHOUSE_STOCK_MAX_ATTEMPTS - 1; // HubSpot attemptNumber is 0-based

function build({ requireMessageHS = true, createNote, associateObjectsDefault } = {}) {
  const hubspotClient = {
    createNote: createNote ?? jest.fn(async () => ({ id: 'note-1' })),
    associateObjectsDefault: associateObjectsDefault ?? jest.fn(async () => ({})),
  };
  const logger = { error: jest.fn(), warn: jest.fn() };
  return {
    hubspotClient,
    logger,
    notify: buildNotifySelectedWarehouseStockFailure({
      hubspotClient,
      getWebhookFailureNotificationConfig: jest.fn(async () => ({ requireMessageHS })),
      logger,
    }),
  };
}

const ARGS = {
  tenantModels: {},
  tenantKey: 't',
  token: 'tok',
  dealId: '77',
  lineItemId: '900',
  warehouseCode: 'ALM-0002',
  error: new Error('SAP rejected the request'),
  attemptNumber: LAST,
};

describe('isLastAttempt', () => {
  it('is true only for the final 0-based attempt', () => {
    expect(isLastAttempt(LAST)).toBe(true);
    expect(isLastAttempt(0)).toBe(false);
    expect(isLastAttempt(LAST + 1)).toBe(false);
    expect(isLastAttempt(undefined)).toBe(false);
    expect(isLastAttempt('abc')).toBe(false);
    expect(isLastAttempt(2, 3)).toBe(true);
  });
});

describe('buildNotifySelectedWarehouseStockFailure', () => {
  it('writes one note with the SAP error, warehouse and line item on the last attempt', async () => {
    const { notify, hubspotClient } = build();

    await notify(ARGS);

    expect(hubspotClient.createNote).toHaveBeenCalledTimes(1);
    const [token, payload] = hubspotClient.createNote.mock.calls[0];
    expect(token).toBe('tok');
    expect(payload.body).toContain('SAP rejected the request');
    expect(payload.body).toContain('ALM-0002');
    expect(payload.body).toContain('900');
    expect(hubspotClient.associateObjectsDefault).toHaveBeenCalledWith(
      'tok', 'note', 'note-1', 'deal', '77'
    );
  });

  it('writes no note on an earlier attempt', async () => {
    const { notify, hubspotClient } = build();

    await notify({ ...ARGS, attemptNumber: 0 });

    expect(hubspotClient.createNote).not.toHaveBeenCalled();
  });

  it('does not throw and logs when createNote rejects', async () => {
    const { notify, logger } = build({ createNote: jest.fn(async () => { throw new Error('hubspot down'); }) });

    await expect(notify(ARGS)).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });

  it('writes no note when requireMessageHS is off', async () => {
    const { notify, hubspotClient } = build({ requireMessageHS: false });

    await notify(ARGS);

    expect(hubspotClient.createNote).not.toHaveBeenCalled();
  });

  it('writes no note and does not throw without a deal id', async () => {
    const { notify, hubspotClient } = build();

    await expect(notify({ ...ARGS, dealId: undefined })).resolves.toBeUndefined();
    expect(hubspotClient.createNote).not.toHaveBeenCalled();
  });
});
