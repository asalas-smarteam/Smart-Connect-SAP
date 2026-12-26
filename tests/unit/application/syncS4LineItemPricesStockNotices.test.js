import { jest } from '@jest/globals';
import SyncS4LineItemPricesByPriceList from '../../../src/application/use-cases/SyncS4LineItemPricesByPriceList.js';
import { buildLineItemPriceNoteBody } from '../../../src/domain/prices/lineItemPriceNote.service.js';
import { buildPriceOutageStockLine } from '../../../src/domain/warehouses/stock-notice.service.js';
import { createSapCallRecorder } from '../../../src/infrastructure/sap/sapCallRecorder.js';
import { normalizeSelectedWarehouseStockConfig } from '../../../src/domain/warehouses/selected-warehouse-stock.service.js';

const CANDIDATES = [{
  conditionRecord: '1',
  conditionTable: '502',
  priceListType: 'ZC',
  material: 'MAT1',
  conditionRateValue: 2,
  conditionCurrency: 'USD',
  conditionQuantity: 1,
  conditionQuantityUnit: 'EA',
  conditionIsDeleted: false,
}];

const configWith = (stockNotices) => normalizeSelectedWarehouseStockConfig({
  isActive: true,
  allowedWarehousesByPlant: { P100: ['W01'] },
  autoStock: { isActive: true },
  ...(stockNotices ? { stockNotices } : {}),
});

const BOTH = configWith({ noStock: { enabled: true }, unavailable: { enabled: true } });
const WRITABLE = new Set(['stock_total', 'lotes_detalle']);

// MAT1 has stock; MAT2 and MAT3 have none.
const ROWS = {
  stockRows: [{
    Material: 'MAT1',
    Plant: 'P100',
    StorageLocation: 'W01',
    Batch: 'B-001',
    InventorySpecialStockType: '',
    InventoryStockType: '01',
    MatlWrhsStkQtyInMatlBaseUnit: '26000',
  }],
  batchRows: [{ Material: 'MAT1', Batch: 'B-001', ShelfLifeExpirationDate: '2028-12-01T00:00:00.000Z' }],
};

function build({
  config = BOTH,
  batchError = null,
  history = null,
  notifier = jest.fn(async () => true),
  candidates = CANDIDATES,
  sapDownError = null,
  updateError = null,
  getConfig = null,
} = {}) {
  const updateLineItems = jest.fn(async () => {
    if (updateError) {
      throw updateError;
    }
    return { payload: {}, response: { results: [{ id: '1' }] } };
  });
  const logger = { warn: jest.fn(), info: jest.fn() };
  const useCase = new SyncS4LineItemPricesByPriceList({
    credentialRepository: {
      resolveS4PriceListConfig: jest.fn(async () => ({
        conditionType: 'ZPR0', currencyProperty: 'cur', defaultPriceListType: 'ZA', defaultPriceListBySalesArea: {},
      })),
      resolveHubspotCredentials: jest.fn(async () => ({})),
      resolveSapCredentials: jest.fn(async () => ({ serviceLayerBaseUrl: 'https://sap' })),
    },
    createPriceListClient: () => ({
      fetchCustomerSalesAreas: async () => {
        if (sapDownError) {
          throw sapDownError;
        }

        return [{
          Customer: 'C1', SalesOrganization: 'P100', DistributionChannel: '01', Division: 'SC', PriceListType: 'ZC',
        }];
      },
      fetchConditionCandidates: async () => candidates,
    }),
    hubspotPriceClient: {
      getAccessToken: async () => 'token',
      updateLineItems,
      updateDealAmount: async () => ({ payload: {}, response: {} }),
    },
    buildErrorResponseSnapshot: (error) => ({ message: error.message }),
    buildWebhookSyncErrorEntry: (entry) => entry,
    buildLineItemPriceAudit: (trail) => trail,
    createSapCallRecorder,
    notifyLineItemPriceOutcome: notifier,
    dateProvider: () => new Date('2026-12-14T10:00:00.000Z'),
    logger,
    listWritableLineItemPropertyNames: async () => WRITABLE,
    selectedWarehouseConfigRepository: { getConfig: getConfig ?? jest.fn(async () => config) },
    selectedWarehouseStockResolver: { resolveStock: jest.fn(async () => new Map()) },
    selectedWarehouseBatchResolver: {
      resolveBatchRows: jest.fn(async () => {
        if (batchError) {
          throw batchError;
        }
        return ROWS;
      }),
    },
    ...(history ? { stockNoticeHistory: history } : {}),
  });

  return { useCase, updateLineItems, notifier, logger };
}

const CONTEXT = { tenantModels: {}, tenant: {}, tenantKey: 'tenant-a' };
const line = (id, itemCode) => ({ id, itemCode, quantity: 1, properties: {} });
const payload = (lineItems) => ({
  dealId: '77', customer: 'C1', salesOrganization: 'p100', distributionChannel: '01', lineItems,
});

const stockBodies = (notifier) => notifier.mock.calls
  .map(([call]) => call.body)
  .filter((body) => typeof body === 'string' && body.includes('Inventario:'));
const noticeOf = (result) => result.audit.rounds[0].selectedWarehouseStock.stockNotice;
const timeout = () => Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
const httpError = (status) => Object.assign(new Error(`Request failed with status code ${status}`), {
  response: { status },
});

describe('INV-09: SAP answered and the product has no available stock', () => {
  it('writes ONE note for the event, listing each product once, however many lines carry it', async () => {
    const { useCase, notifier, updateLineItems } = build();

    const result = await useCase.execute(
      payload([line('1', 'MAT1'), line('2', 'MAT2'), line('3', 'MAT2'), line('4', 'MAT3')]),
      CONTEXT
    );

    const bodies = stockBodies(notifier);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('<strong>MAT2</strong>, <strong>MAT3</strong>');
    expect(bodies[0]).toContain('sin stock disponible');
    expect(bodies[0]).toContain('sociedad P100');
    expect(bodies[0]).not.toContain('MAT1');
    expect(notifier).toHaveBeenCalledWith(expect.objectContaining({
      dealId: '77', tenantKey: 'tenant-a', token: 'token',
    }));
    expect(noticeOf(result)).toEqual(expect.objectContaining({
      kind: 'noStock', plant: 'P100', products: ['MAT2', 'MAT3'], noteWritten: true,
    }));

    // The stock and the price are written exactly as without the notice: total 0 and empty detail.
    const properties = updateLineItems.mock.calls[0][0].enrichedLineItems.map((item) => item.warehouseStockProperties);
    expect(properties).toEqual([
      { stock_total: 26000, lotes_detalle: 'P100 - W01 - B-001 - vence 2028-12-01 - 26,000' },
      { stock_total: 0, lotes_detalle: '' },
      { stock_total: 0, lotes_detalle: '' },
      { stock_total: 0, lotes_detalle: '' },
    ]);
  });

  it('writes no note when every product has stock', async () => {
    const { useCase, notifier } = build();

    const result = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
    expect(noticeOf(result)).toEqual(expect.objectContaining({ kind: null, products: [], signature: '' }));
  });

  it('also covers the lines the price sync skipped (no price at all), still one note', async () => {
    const { useCase, notifier } = build({ candidates: [] });

    await expect(useCase.execute(payload([line('1', 'MAT2'), line('2', 'MAT3')]), CONTEXT))
      .rejects.toThrow('No line item prices could be resolved');

    expect(stockBodies(notifier)).toHaveLength(1);
    expect(stockBodies(notifier)[0]).toContain('<strong>MAT2</strong>, <strong>MAT3</strong>');
  });

  it('does not write it when only the "unavailable" notice is on', async () => {
    const { useCase, notifier } = build({ config: configWith({ unavailable: { enabled: true } }) });

    await useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
  });
});

describe('INV-10: SAP did not answer', () => {
  it.each([
    ['a timeout', timeout()],
    ['a refused connection', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
    ['a 503', httpError(503)],
    ['a 500', httpError(500)],
  ])('writes the unavailable note with %s, keeps the price and the existing stock, and does not block', async (_name, error) => {
    const { useCase, notifier, updateLineItems } = build({ batchError: error });

    const result = await useCase.execute(payload([line('1', 'MAT1'), line('2', 'MAT2')]), CONTEXT);

    const bodies = stockBodies(notifier);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('no disponible por el momento');
    expect(bodies[0]).toContain('puede no estar al día');
    expect(bodies[0]).toContain('<strong>MAT1</strong>, <strong>MAT2</strong>');
    expect(bodies[0]).not.toContain('sin stock disponible');

    // The price is written as always...
    expect(updateLineItems).toHaveBeenCalledTimes(1);
    const sent = updateLineItems.mock.calls[0][0].enrichedLineItems;
    expect(sent.map((item) => item.Price)).toEqual([2, 2]);
    // ...and the stock properties are neither cleared nor written as 0: they are not sent at all.
    expect(sent.every((item) => item.warehouseStockProperties === undefined)).toBe(true);

    expect(result.data.lineItems).toHaveLength(2);
    expect(noticeOf(result)).toEqual(expect.objectContaining({ kind: 'unavailable', noteWritten: true }));
    expect(result.audit.rounds[0].selectedWarehouseStock.error).toEqual({ message: error.message });
  });

  it('is one note for the event even with many lines of the same product', async () => {
    const { useCase, notifier } = build({ batchError: timeout() });

    await useCase.execute(payload([line('1', 'MAT1'), line('2', 'MAT1'), line('3', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(1);
    expect(stockBodies(notifier)[0]).toContain('la línea de <strong>MAT1</strong>');
  });

  it('does not call a 4xx "SAP is down": no note, and the failure is handled as it is today', async () => {
    const { useCase, notifier, updateLineItems } = build({ batchError: httpError(400) });

    const result = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
    expect(updateLineItems).toHaveBeenCalledTimes(1);
    expect(result.audit.rounds[0].selectedWarehouseStock).toEqual({
      warnings: [], error: { message: 'Request failed with status code 400' },
    });
  });

  it('does not call a code bug "SAP is down"', async () => {
    const { useCase, notifier } = build({ batchError: new TypeError('x is not a function') });

    await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
  });

  it('does not write it when only the "noStock" notice is on', async () => {
    const { useCase, notifier } = build({
      config: configWith({ noStock: { enabled: true } }), batchError: timeout(),
    });

    const result = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
    // Same audit as without the option.
    expect(result.audit.rounds[0].selectedWarehouseStock).toEqual({
      warnings: [], error: { message: 'timeout of 30000ms exceeded' },
    });
  });
});

describe('SAP down so completely that the price cannot be read either', () => {
  const OUTAGE_LINE = buildPriceOutageStockLine();
  const ON = configWith({ unavailable: { enabled: true } });
  const priceNoteBodies = (notifier) => notifier.mock.calls.map(([call]) => call.body);

  // What the tenant gets today (and with the option off): the technical price note, nothing else.
  const todaysNote = (message) => buildLineItemPriceNoteBody({
    customer: 'C1', newCustomer: false, salesArea: null, priceListType: null, reasonCode: null,
    customerSalesAreas: [], skippedLineItems: [], fatalErrorMessage: message,
  });

  it('with the option on, the SAME price failure note says SAP did not answer: one note, not two', async () => {
    const { useCase, notifier, updateLineItems } = build({ config: ON, sapDownError: timeout() });

    await expect(useCase.execute(payload([line('1', 'MAT1')]), CONTEXT))
      .rejects.toThrow('timeout of 30000ms exceeded');

    expect(notifier).toHaveBeenCalledTimes(1);
    const [body] = priceNoteBodies(notifier);

    expect(body).toBe(todaysNote('timeout of 30000ms exceeded') + OUTAGE_LINE);
    expect(body).toContain('Precios de SAP: no se pudieron actualizar');
    expect(body).toContain('SAP no respondió en este momento');
    expect(body).toContain('se pudo consultar el inventario');
    expect(body).toContain('puede no estar al día');
    // No stock notice of its own, and nothing is written to the lines (stock neither cleared nor 0).
    expect(stockBodies(notifier)).toHaveLength(0);
    expect(updateLineItems).not.toHaveBeenCalled();
  });

  it.each([
    ['a timeout', timeout()],
    ['a refused connection', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
    ['a 502', httpError(502)],
    ['a 503', httpError(503)],
  ])('adds the paragraph with %s', async (_name, error) => {
    const { useCase, notifier } = build({ config: ON, sapDownError: error });

    await expect(useCase.execute(payload([line('1', 'MAT1')]), CONTEXT)).rejects.toThrow(error.message);

    expect(priceNoteBodies(notifier)).toEqual([todaysNote(error.message) + OUTAGE_LINE]);
  });

  it('keeps what the failure does today: same error thrown, same fatal audit, no price write', async () => {
    const { useCase } = build({ config: ON, sapDownError: timeout() });

    const error = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT).catch((caught) => caught);

    expect(error.message).toBe('timeout of 30000ms exceeded');
    expect(error.lineItemPriceAudit.fatalError).toEqual(
      expect.objectContaining({ message: 'timeout of 30000ms exceeded' })
    );
    expect(error.syncLogWebhookErrors).toHaveLength(1);
    expect(error.lineItemPriceAudit.rounds[0].selectedWarehouseStock.stockNotice).toEqual(
      expect.objectContaining({
        kind: 'unavailable', plant: 'P100', products: [], source: 'priceFailure', noteWritten: true,
      })
    );
  });

  describe.each([
    ['no stockNotices block', configWith(null)],
    ['only noStock on', configWith({ noStock: { enabled: true } })],
    ['both switches false', configWith({ noStock: { enabled: false }, unavailable: { enabled: false } })],
    ['non-boolean switches', configWith({ unavailable: { enabled: 'true' } })],
  ])('with the option off (%s)', (_name, config) => {
    it('the note is identical to today, and nothing extra is read or recorded', async () => {
      const history = { readLast: jest.fn(async () => null) };
      const { useCase, notifier } = build({ config, sapDownError: timeout(), history });

      const error = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT).catch((caught) => caught);

      expect(priceNoteBodies(notifier)).toEqual([todaysNote('timeout of 30000ms exceeded')]);
      expect(history.readLast).not.toHaveBeenCalled();
      expect(error.lineItemPriceAudit.rounds).toEqual([]);
    });
  });

  it.each([
    ['a 400', httpError(400)],
    ['a 401', httpError(401)],
    ['a 404', httpError(404)],
    ['a code error', new TypeError('x is not a function')],
  ])('with %s the note is identical to today, even with the option on', async (_name, error) => {
    const { useCase, notifier } = build({ config: ON, sapDownError: error });

    const caught = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT).catch((e) => e);

    expect(priceNoteBodies(notifier)).toEqual([todaysNote(error.message)]);
    expect(caught.lineItemPriceAudit.rounds).toEqual([]);
  });

  it('a HubSpot 5xx is not "SAP did not answer": no paragraph', async () => {
    const { useCase, notifier } = build({ config: ON, updateError: httpError(503) });

    await expect(useCase.execute(payload([line('1', 'MAT1')]), CONTEXT)).rejects.toThrow('503');

    // The failure happens after the sales area was resolved, so the note carries that context; what
    // matters is that it is the plain price failure note, without the outage paragraph.
    const bodies = priceNoteBodies(notifier);

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain('Precios de SAP: no se pudieron actualizar');
    expect(bodies[0]).toContain('Motivo: Request failed with status code 503');
    expect(bodies[0]).not.toContain('SAP no respondió');
    expect(bodies[0].endsWith(OUTAGE_LINE)).toBe(false);
  });

  it('does not touch the note when the config cannot be read', async () => {
    const getConfig = jest.fn(async () => { throw new Error('mongo down'); });
    const { useCase, notifier } = build({ getConfig, sapDownError: timeout() });

    await expect(useCase.execute(payload([line('1', 'MAT1')]), CONTEXT))
      .rejects.toThrow('timeout of 30000ms exceeded');

    expect(priceNoteBodies(notifier)).toEqual([todaysNote('timeout of 30000ms exceeded')]);
  });

  describe('retries of the same outage', () => {
    const chain = () => {
      let last = null;
      return {
        remember: (error) => {
          last = error?.lineItemPriceAudit?.rounds?.[0]?.selectedWarehouseStock?.stockNotice ?? last;
        },
        readLast: jest.fn(async () => last),
      };
    };

    it('do not repeat the note: the first one goes out, the retries are skipped, the error is still thrown', async () => {
      const history = chain();
      const bodies = [];
      const errors = [];

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const { useCase, notifier } = build({ config: ON, sapDownError: timeout(), history });
        const error = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT).catch((e) => e);

        history.remember(error);
        errors.push(error);
        bodies.push(...priceNoteBodies(notifier));
      }

      expect(bodies).toEqual([todaysNote('timeout of 30000ms exceeded') + OUTAGE_LINE]);
      // Every retry still fails exactly as before (HubSpot keeps redelivering, the price is untouched).
      expect(errors.map((error) => error.message)).toEqual(Array(3).fill('timeout of 30000ms exceeded'));
      expect(errors[1].lineItemPriceAudit.rounds[0].selectedWarehouseStock.stockNotice)
        .toEqual(expect.objectContaining({ noteWritten: true, skipped: 'unchanged' }));
      expect(errors[2].skipRedelivery).toBe(errors[0].skipRedelivery);
    });

    it('write it again when the first note was never really created', async () => {
      const history = chain();
      const first = build({ config: ON, sapDownError: timeout(), history, notifier: jest.fn(async () => false) });
      history.remember(await first.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT).catch((e) => e));

      const second = build({ config: ON, sapDownError: timeout(), history });
      await second.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT).catch(() => {});

      expect(priceNoteBodies(second.notifier)).toEqual([todaysNote('timeout of 30000ms exceeded') + OUTAGE_LINE]);
    });

    it('write it again after SAP came back in between', async () => {
      const history = chain();
      const down = build({ config: ON, sapDownError: timeout(), history });
      history.remember(await down.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT).catch((e) => e));

      // SAP is back: a successful event leaves its own record (nothing to tell), which resets the chain.
      const ok = build({ config: ON, history });
      const result = await ok.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);
      history.remember({ lineItemPriceAudit: result.audit });

      const downAgain = build({ config: ON, sapDownError: timeout(), history });
      await downAgain.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT).catch(() => {});

      expect(priceNoteBodies(downAgain.notifier)).toEqual([todaysNote('timeout of 30000ms exceeded') + OUTAGE_LINE]);
    });

    it('fail open: if the history cannot be read, the note goes out', async () => {
      const history = { readLast: jest.fn(async () => { throw new Error('mongo down'); }) };
      const { useCase, notifier } = build({ config: ON, sapDownError: timeout(), history });

      await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT).catch(() => {});

      expect(priceNoteBodies(notifier)).toEqual([todaysNote('timeout of 30000ms exceeded') + OUTAGE_LINE]);
    });

    it('with the option off every retry writes the note, exactly as today', async () => {
      const bodies = [];

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { useCase, notifier } = build({ config: configWith(null), sapDownError: timeout() });
        await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT).catch(() => {});
        bodies.push(...priceNoteBodies(notifier));
      }

      expect(bodies).toEqual(Array(2).fill(todaysNote('timeout of 30000ms exceeded')));
    });
  });
});

describe('the option off: everything stays as it is today', () => {
  const OFF = [
    ['no stockNotices block', configWith(null)],
    ['an empty stockNotices block', configWith({})],
    ['both switches false', configWith({ noStock: { enabled: false }, unavailable: { enabled: false } })],
    ['non-boolean switches', configWith({ noStock: { enabled: 'true' }, unavailable: { enabled: 1 } })],
  ];

  it.each(OFF)('INV-09 situation with %s: no stock note and no stockNotice in the audit', async (_name, config) => {
    const { useCase, notifier } = build({ config });

    const result = await useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
    expect(result.audit.rounds[0].selectedWarehouseStock).not.toHaveProperty('stockNotice');
  });

  it.each(OFF)('INV-10 situation with %s: no stock note, price written, audit as before', async (_name, config) => {
    const { useCase, notifier, updateLineItems } = build({ config, batchError: timeout() });

    const result = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(0);
    expect(updateLineItems).toHaveBeenCalledTimes(1);
    expect(result.audit.rounds[0].selectedWarehouseStock).toEqual({
      warnings: [], error: { message: 'timeout of 30000ms exceeded' },
    });
  });

  it('never reads the history', async () => {
    const history = { readLast: jest.fn(async () => null) };
    const { useCase } = build({ config: configWith(null), history });

    await useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(history.readLast).not.toHaveBeenCalled();
  });
});

describe('the same notice is not written twice', () => {
  // A history that returns what the previous run left in its audit, like the real repository.
  const chain = () => {
    let last = null;
    return {
      remember: (result) => { last = noticeOf(result); },
      readLast: jest.fn(async () => last),
    };
  };

  it('skips the second identical event and keeps the chain going', async () => {
    const history = chain();
    const first = build({ history });
    const firstResult = await first.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);
    history.remember(firstResult);

    const second = build({ history });
    const secondResult = await second.useCase.execute(payload([line('1', 'MAT2'), line('2', 'MAT1')]), CONTEXT);
    history.remember(secondResult);

    expect(stockBodies(first.notifier)).toHaveLength(1);
    expect(stockBodies(second.notifier)).toHaveLength(0);
    expect(noticeOf(secondResult)).toEqual(expect.objectContaining({ noteWritten: true, skipped: 'unchanged' }));

    // A third identical event is still skipped: the skip carried noteWritten forward.
    const third = build({ history });
    await third.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);
    expect(stockBodies(third.notifier)).toHaveLength(0);
  });

  it('writes again when the set of products changed', async () => {
    const history = chain();
    const first = build({ history });
    history.remember(await first.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT));

    const second = build({ history });
    await second.useCase.execute(payload([line('1', 'MAT2'), line('2', 'MAT3')]), CONTEXT);

    expect(stockBodies(second.notifier)).toHaveLength(1);
    expect(stockBodies(second.notifier)[0]).toContain('<strong>MAT2</strong>, <strong>MAT3</strong>');
  });

  it('writes again when the previous note was never really written', async () => {
    const history = chain();
    const first = build({ history, notifier: jest.fn(async () => false) });
    const firstResult = await first.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);
    history.remember(firstResult);

    expect(noticeOf(firstResult).noteWritten).toBe(false);

    const second = build({ history });
    await second.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(stockBodies(second.notifier)).toHaveLength(1);
  });

  it('writes again when the notice went away and came back', async () => {
    const history = chain();
    const first = build({ history });
    history.remember(await first.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT));

    const recovered = build({ history });
    history.remember(await recovered.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT));

    const back = build({ history });
    await back.useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(stockBodies(back.notifier)).toHaveLength(1);
  });

  it('treats an outage after a successful read as a new notice, even with the same products', async () => {
    const history = chain();
    const config = configWith({ unavailable: { enabled: true } });
    const outage = build({ history, config, batchError: timeout() });
    history.remember(await outage.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT));

    // SAP is back: the read succeeds and records that there is nothing to tell.
    const ok = build({ history, config });
    history.remember(await ok.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT));

    const outageAgain = build({ history, config, batchError: timeout() });
    await outageAgain.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(outage.notifier)).toHaveLength(1);
    expect(stockBodies(outageAgain.notifier)).toHaveLength(1);
  });

  it('skips a repeated outage note too', async () => {
    const history = chain();
    const first = build({ history, batchError: timeout() });
    history.remember(await first.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT));

    const second = build({ history, batchError: timeout() });
    await second.useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(stockBodies(second.notifier)).toHaveLength(0);
  });

  it('fails open: if the history cannot be read, the note is written', async () => {
    const history = { readLast: jest.fn(async () => { throw new Error('mongo down'); }) };
    const { useCase, notifier, logger } = build({ history });

    await useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(stockBodies(notifier)).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'mongo down' }));
  });
});

describe('a failed note never fails the price or the stock', () => {
  it('survives a notifier that throws', async () => {
    const notifier = jest.fn(async ({ body }) => {
      if (typeof body === 'string' && body.includes('Inventario:')) {
        throw new Error('hubspot down');
      }
      return true;
    });
    const { useCase, updateLineItems, logger } = build({ notifier });

    const result = await useCase.execute(payload([line('1', 'MAT2')]), CONTEXT);

    expect(updateLineItems).toHaveBeenCalledTimes(1);
    expect(updateLineItems.mock.calls[0][0].enrichedLineItems[0].warehouseStockProperties)
      .toEqual({ stock_total: 0, lotes_detalle: '' });
    expect(result.meta.dealUpdated).toBe(true);
    expect(noticeOf(result).noteWritten).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ error: 'hubspot down' }));
  });

  it('survives a notifier that reports it could not write (returns false)', async () => {
    const { useCase, updateLineItems } = build({ notifier: jest.fn(async () => false), batchError: timeout() });

    const result = await useCase.execute(payload([line('1', 'MAT1')]), CONTEXT);

    expect(updateLineItems).toHaveBeenCalledTimes(1);
    expect(noticeOf(result)).toEqual(expect.objectContaining({ kind: 'unavailable', noteWritten: false }));
  });
});
